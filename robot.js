'use strict';

// Robot transport mock: WS server + MQTT mock client.
// 只处理信封层（WsEnvelope/WsResponse），不懂业务消息——任何 REQUEST 回 code:0，
// SUBSCRIBE 定时推假 state 帧，直到 UNSUBSCRIBE。SDK（声网）与本 mock 无关。
//
// 线格式（照 app 源码）：
//   WS  ws://<ip>:9001  ← 客户端发 WsEnvelope(proto bytes)，服务端回 WsResponse(proto bytes)
//   MQTT  订阅 /minibot/sub/$sn（收 WsEnvelope），按 app_id 发布 /minibot/pub/$appId
//         cloud/* 发布 JSON CloudEvent（app 侧 MqttConnection 分流）

const path = require('path');
const protobuf = require('protobufjs');
const { WebSocketServer } = require('ws');
const mqtt = require('mqtt');

const WS_PORT = process.env.WS_PORT || 9001;
// broker 你还没部署，留空则跳过 MQTT。部署后设 MQTT_BROKER_URL=mqtt://host:1883
const MQTT_BROKER_URL = process.env.MQTT_BROKER_URL || '';
const ROBOT_SN = process.env.ROBOT_SN || 'SN_PLACEHOLDER';

// MsgType 枚举（照 websocket_base.proto）
const MsgType = { UNDEFINE: 0, REQUEST: 1, SUBSCRIBE: 2, UNSUBSCRIBE: 3 };
const MsgTypeName = { 0: '未定义', 1: '请求', 2: '订阅', 3: '取消订阅' };

// 短 id：只留前 8 位，日志好读
const shortId = (id) => (id || '').slice(0, 8);
const mqttResponseTopic = (appId) =>
  appId && !/[\0/+#]/.test(appId) ? `/minibot/pub/${appId}` : null;

let WsEnvelope, WsResponse, appRoot;

async function loadProto() {
  const P = (f) => path.join(__dirname, 'proto', f);
  const base = await protobuf.load(P('websocket_base.proto'));
  WsEnvelope = base.lookupType('magiclab_ws.WsEnvelope');
  WsResponse = base.lookupType('magiclab_ws.WsResponse');
  // 业务 proto 一起加载，供路由表按 domain.method 填响应 payload。
  appRoot = await protobuf.load([
    P('app_common.proto'),
    P('app_motion.proto'),
    P('app_voice.proto'),
    P('app_stream.proto'),
  ]);
}

const decodeEnvelope = (buf) => WsEnvelope.decode(buf);
const encodeResponse = (obj) =>
  WsResponse.encode(WsResponse.create(obj)).finish();

// 把业务消息编成 payload bytes（按 proto type 名 + 字段对象）
function encodePayload(typeName, obj) {
  const T = appRoot.lookupType(`magiclab_app.${typeName}`);
  return T.encode(T.create(obj)).finish();
}

// 路由表：domain.method → { type: 响应消息名, data: mock 字段 }。
// 只列「返回非 EmptyResponse」的 method；未列出的一律回空 payload（EmptyResponse）。
// 来源：各 app_*.proto 的 service rpc 定义。
const ROUTES = {
  'NetworkService.configureWifi': {
    type: 'ConfigureWifiResponse',
    data: { sn: 'SN-MOCK-0001', lanIp: '192.168.1.35' },
  },
  'VoiceService.getVolume': { type: 'VolumeResponse', data: { volume: 50 } },
  'VoiceService.getTtsVoiceTone': { type: 'VoiceToneResponse', data: { tone: 'default' } },
  'StreamService.streamOpen': {
    type: 'OpenStreamResponse',
    data: {
      stream_id: 'mock-stream-1',
      ice_servers: [{ urls: ['stun:stun.l.google.com:19302'] }],
    },
  },
  'StreamService.streamSdpOffer': {
    type: 'SdpAnswerResponse',
    data: { stream_id: 'mock-stream-1', sdp_answer: 'mock-sdp-answer' },
  },
  'StreamService.streamPhoto': {
    type: 'TakePhotoResponse',
    data: { url: 'https://example.com/mock-photo.jpg', timestamp_ms: Date.now(), width: 1280, height: 720, position: 0 },
  },
  'StreamService.streamRecordStart': {
    type: 'StartRecordResponse',
    data: { record_id: 'mock-rec-1', start_time_ms: Date.now(), position: 0 },
  },
  'StreamService.streamRecordStop': {
    type: 'StopRecordResponse',
    data: { record_id: 'mock-rec-1', url: 'https://example.com/mock-video.mp4', duration_ms: 5000, size_bytes: 1024 },
  },
};

// 造一条成功响应。有路由命中则填对应业务 payload，否则空 payload（EmptyResponse）。
function okResponse(id, route, message = 'ok') {
  const r = ROUTES[route];
  const payload = r ? encodePayload(r.type, r.data) : new Uint8Array();
  return encodeResponse({ id, code: 0, message, payload });
}

// 收到一个信封，返回要发回的响应 buffer 数组（SUBSCRIBE 返回首帧，后续靠定时器）。
// sendResp: 推一帧回客户端；返回一个 cleanup（UNSUBSCRIBE/断开时调用）。
function handleEnvelope(buf, sendResp, subs) {
  let env;
  try {
    env = decodeEnvelope(buf);
  } catch (e) {
    console.log(`  ⚠ 坏信封，丢弃: ${e.message}`);
    return;
  }
  const route = `${env.domain}.${env.method}`;
  const r = ROUTES[route];
  // 收到什么，人话打印
  console.log(`  📥 收到[${MsgTypeName[env.type] || env.type}] ${route}  (id ${shortId(env.id)})`);

  // 回什么，把业务数据也打出来
  const replyDesc = r
    ? `${r.type} ${JSON.stringify(r.data)}`
    : '空响应 (EmptyResponse)';

  switch (env.type) {
    case MsgType.REQUEST:
      console.log(`  📤 回复 code=0  ${replyDesc}`);
      sendResp(okResponse(env.id, route), env);
      break;
    case MsgType.SUBSCRIBE: {
      console.log(`  📤 订阅确认，之后每秒推送: ${replyDesc}`);
      sendResp(okResponse(env.id, route, 'subscribed'), env);
      // 每秒推一条同 id 的帧（同 route 的 payload），直到 UNSUBSCRIBE
      const timer = setInterval(() => {
        console.log(`  📤 推送 (id ${shortId(env.id)}): ${replyDesc}`);
        sendResp(okResponse(env.id, route, 'tick'), env);
      }, 1000);
      subs.set(env.id, timer);
      break;
    }
    case MsgType.UNSUBSCRIBE: {
      const timer = subs.get(env.id);
      if (timer) {
        clearInterval(timer);
        subs.delete(env.id);
      }
      console.log(`  📤 已停止推送 (id ${shortId(env.id)})`);
      sendResp(okResponse(env.id, route, 'unsubscribed'), env);
      break;
    }
    default:
      console.log(`  ⚠ 未知消息类型=${env.type}，忽略`);
  }
}

// ═══════════════ WS server ═══════════════
function startWs() {
  const wss = new WebSocketServer({ port: WS_PORT, host: '0.0.0.0' });
  wss.on('connection', (ws) => {
    console.log(`\n🔌 WS 客户端接入`);
    const subs = new Map(); // id → interval timer
    const sendResp = (buf) => ws.readyState === ws.OPEN && ws.send(buf);
    ws.on('message', (data) => handleEnvelope(data, sendResp, subs));
    ws.on('close', () => {
      subs.forEach(clearInterval);
      subs.clear();
      console.log(`🔌 WS 客户端断开`);
    });
    ws.on('error', (e) => console.log(`  ⚠ WS error: ${e.message}`));
  });
  console.log(`✅ robot WS  → ws://0.0.0.0:${WS_PORT}`);
}

// ═══════════════ MQTT mock 机器人客户端 ═══════════════
// 订阅 /minibot/sub/$sn（收 app 发的信封），按信封 app_id 定向回复。
// broker 未部署（MQTT_BROKER_URL 空）则跳过，你部署后设环境变量即用。
function startMqtt() {
  if (!MQTT_BROKER_URL) {
    console.log(`⏭  MQTT 跳过（未设 MQTT_BROKER_URL）。部署 broker 后：`);
    console.log(`     MQTT_BROKER_URL=mqtt://<host>:1883 npm start`);
    return;
  }
  const cmdTopic = `/minibot/sub/${ROBOT_SN}`;
  console.log(`\n🔗 MQTT 连接中...`);
  console.log(`   broker: ${MQTT_BROKER_URL}`);
  console.log(`   订阅: ${cmdTopic}`);
  console.log(`   响应: /minibot/pub/{appId}`);

  const client = mqtt.connect(MQTT_BROKER_URL);
  const subs = new Map();

  client.on('connect', () => {
    console.log(`✅ MQTT 已连接`);
    client.subscribe(cmdTopic, { qos: 1 }, (err) => {
      if (err) {
        console.log(`  ⚠ 订阅失败: ${err.message}`);
      } else {
        console.log(`✅ 已订阅 ${cmdTopic}`);
      }
    });
  });

  client.on('message', (topic, payload) => {
    if (topic !== cmdTopic) return;
    console.log(`\n📨 MQTT 收到消息 (${payload.length} bytes)`);
    handleEnvelope(
      payload,
      (buf, env) => {
        const responseTopic = mqttResponseTopic(env.appId);
        if (!responseTopic) {
          console.log(`  ⚠ MQTT 信封缺少 app_id，无法确定响应 Topic，丢弃响应`);
          return;
        }
        console.log(`📤 MQTT 发布响应到 ${responseTopic} (${buf.length} bytes)`);
        client.publish(responseTopic, buf, { qos: 1, retain: false });
      },
      subs
    );
  });

  client.on('error', (e) => console.log(`❌ MQTT error: ${e.message}`));
  client.on('reconnect', () => console.log(`🔄 MQTT 重连中...`));
  client.on('offline', () => console.log(`⚠️  MQTT 离线`));
  client.on('close', () => console.log(`🔌 MQTT 连接关闭`));
}

module.exports = {
  loadProto,
  startWs,
  startMqtt,
  handleEnvelope,
  mqttResponseTopic,
};
