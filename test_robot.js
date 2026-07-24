'use strict';

// 自检：启 WS server，用 protobuf 编一个 REQUEST + 一个 SUBSCRIBE 发过去，
// 断言收回的 WsResponse id 配对、code=0、SUBSCRIBE 能收到多帧。
const assert = require('assert');
const path = require('path');
const protobuf = require('protobufjs');
const WebSocket = require('ws');
const robot = require('./robot');

(async () => {
  await robot.loadProto();
  robot.startWs();
  const root = await protobuf.load(path.join(__dirname, 'proto', 'websocket_base.proto'));
  const root2 = await protobuf.load(
    ['app_common', 'app_motion', 'app_voice', 'app_stream'].map((f) =>
      path.join(__dirname, 'proto', `${f}.proto`),
    ),
  );
  const Env = root.lookupType('magiclab_ws.WsEnvelope');
  const Resp = root.lookupType('magiclab_ws.WsResponse');
  const enc = (o) => Env.encode(Env.create(o)).finish();

  let routedTopic;
  robot.handleEnvelope(
    enc({ id: 'mqtt-1', domain: 'MotionService', method: 'getState', type: 1, appId: 'APP1' }),
    (buf, env) => {
      assert.equal(Resp.decode(buf).id, 'mqtt-1');
      routedTopic = robot.mqttResponseTopic(env.appId);
    },
    new Map(),
  );
  assert.equal(routedTopic, '/minibot/pub/APP1');
  assert.equal(robot.mqttResponseTopic(''), null, '缺少 app_id 时不应生成响应 Topic');
  assert.equal(robot.mqttResponseTopic('bad/#'), null, '非法 app_id 不应注入 Topic');

  const ws = new WebSocket(`ws://127.0.0.1:${process.env.WS_PORT || 9001}`);
  const got = [];
  await new Promise((r) => ws.on('open', r));

  ws.on('message', (d) => got.push(Resp.decode(d)));

  ws.send(enc({ id: 'req-1', domain: 'MotionService', method: 'setSoftwareEmergency', type: 1, appId: 'APP1' }));
  ws.send(enc({ id: 'sub-1', domain: 'MotionService', method: 'watchState', type: 2 }));
  ws.send(enc({ id: 'vol-1', domain: 'VoiceService', method: 'getVolume', type: 1 }));
  ws.send(enc({ id: 'wifi-1', domain: 'NetworkService', method: 'configureWifi', type: 1 }));

  await new Promise((r) => setTimeout(r, 2500));
  ws.send(enc({ id: 'sub-1', domain: 'MotionService', method: 'watchState', type: 3 }));
  await new Promise((r) => setTimeout(r, 200));

  const req = got.filter((r) => r.id === 'req-1');
  const sub = got.filter((r) => r.id === 'sub-1');
  const vol = got.filter((r) => r.id === 'vol-1');
  const wifi = got.filter((r) => r.id === 'wifi-1');
  assert.equal(req.length, 1, 'REQUEST 应回且仅回一帧');
  assert.equal(req[0].code, 0, 'REQUEST code 应为 0');
  assert.ok(sub.length >= 3, `SUBSCRIBE 应收到 ack + 多帧 tick，实收 ${sub.length}`);
  assert.ok(sub.some((r) => r.message === 'unsubscribed'), '应收到 unsubscribe ack');

  // 业务 payload：getVolume 应解出 VolumeResponse{volume:50}
  const VolResp = root2.lookupType('magiclab_app.VolumeResponse');
  assert.equal(vol.length, 1, 'getVolume 应回一帧');
  const decoded = VolResp.decode(vol[0].payload);
  assert.equal(decoded.volume, 50, `VolumeResponse.volume 应为 50，实为 ${decoded.volume}`);

  const WifiResp = root2.lookupType('magiclab_app.ConfigureWifiResponse');
  assert.equal(wifi.length, 1, 'configureWifi 应回一帧');
  const wifiDecoded = WifiResp.decode(wifi[0].payload);
  assert.equal(wifiDecoded.sn, 'SN-MOCK-0001');
  assert.equal(wifiDecoded.lanIp, '192.168.1.35');

  console.log(`\n✅ robot 自检通过：req=${req.length} sub=${sub.length} wifi.sn=${wifiDecoded.sn}`);
  process.exit(0);
})().catch((e) => {
  console.error('❌ 自检失败:', e.message);
  process.exit(1);
});
