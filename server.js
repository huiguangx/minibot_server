'use strict';

// Mock cloud backend for the minibot Flutter app.
// 目标：改个 baseUrl 就能连，app 代码一行不动。所有响应形状照 app 的 DTO 契约，
// 逻辑不做真的——能打印、能返回 mock 就行。
//
// app 端改这里：lib/core/config/cloud_config.dart 的 baseUrl → http://<本机IP>:3000
//
// 契约要点（来自 app 源码）：
//   envelope: { code, message, data }，code∈{0,200} 视为成功
//   token header: x-auth-tkn
//   验证码：万能码 SMS_CODE（默认 123456），也打印到控制台
//   字段名严格照 *_dto.g.dart 的 json['...'] key

const express = require('express');
const robot = require('./robot');

const PORT = process.env.PORT || 3000;
const SMS_CODE = process.env.SMS_CODE || '123456';

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ─────────────── 请求日志：每个请求都打印 ───────────────
app.use((req, _res, next) => {
  const tkn = req.header('x-auth-tkn');
  console.log(
    `\n▶ ${req.method} ${req.originalUrl}` +
      (tkn ? `  [tkn=${tkn.slice(0, 12)}…]` : '') +
      (req.body && Object.keys(req.body).length
        ? `\n  body: ${JSON.stringify(req.body)}`
        : ''),
  );
  next();
});

// envelope 成功包装
const ok = (data = null, message = 'ok') => ({ code: 0, message, data });
// envelope 失败包装
const fail = (code, message) => ({ code, message, data: null });

// 固定 mock token
const mockToken = () => ({
  token: 'mock-token-abcdef123456',
  user_id: 'u_1001',
  refresh_token: 'mock-refresh-abcdef',
});

// ═══════════════ Auth ═══════════════

// 发送验证码：不真发，打印 + 返回成功
app.post('/api/v1/user/send-sms', (req, res) => {
  const { receiver, action, country_code } = req.body || {};
  console.log(`  📱 验证码 → ${receiver} (action=${action}, cc=${country_code}) 用码: ${SMS_CODE}`);
  res.json(ok());
});

// 注册 / 登录 / 验证码登录 → 都返回 token
app.post('/api/v1/user/register', (_req, res) => res.json(ok(mockToken())));
app.post('/api/v1/user/login', (_req, res) => res.json(ok(mockToken())));
app.post('/api/v1/user/login-sms', (req, res) => {
  const { sms_code } = req.body || {};
  if (sms_code && sms_code !== SMS_CODE) {
    return res.json(fail(10007, `验证码错误（mock 只认 ${SMS_CODE}）`));
  }
  res.json(ok(mockToken()));
});

app.post('/api/v1/user/logout', (_req, res) => res.json(ok()));
app.delete('/api/v1/user/unregister', (_req, res) => res.json(ok()));
app.post('/api/v1/user/forgot-passwd', (_req, res) => res.json(ok()));
app.put('/api/v1/user/modify-password', (_req, res) => res.json(ok()));
app.put('/api/v1/user/change-email', (_req, res) => res.json(ok()));
app.put('/api/v1/user/change-phone', (_req, res) => res.json(ok()));
app.put('/api/v1/user/modify-user', (_req, res) => res.json(ok()));

// 用户信息
app.get('/api/v1/user/users/:id', (req, res) =>
  res.json(
    ok({
      id: req.params.id,
      nickname: 'Mock 用户',
      avatar: '',
      phone: '13800000000',
      email: 'mock@example.com',
      country_code: 'CN',
      created_at: '2026-01-01T00:00:00Z',
    }),
  ),
);

// ═══════════════ Device ═══════════════

app.post('/api/v1/user/bind-device', (_req, res) => res.json(ok()));
app.delete('/api/v1/user/unbind-device', (_req, res) => res.json(ok()));
app.post('/api/v1/user/notify-device-binder', (_req, res) => res.json(ok()));

app.get('/api/v1/user/bound-devices', (_req, res) =>
  res.json(
    ok([
      {
        sn: 'SN-MOCK-0001',
        name: 'Mock 机器人',
        product_type: 'small_dog',
        product_model: 'MINIBOT-X1',
        online: true,
        firmware_version: '1.0.0',
      },
    ]),
  ),
);

app.get('/api/v1/device/devices/binding/:sn', (req, res) =>
  res.json(
    ok({
      sn: req.params.sn,
      bound: false,
      binder_id: '',
      binder_name: '',
      bound_at: '',
    }),
  ),
);

// ═══════════════ OSS ═══════════════

app.post('/api/v1/oss/apply-sts', (_req, res) =>
  res.json(
    ok({
      access_key_id: 'mock-ak',
      access_key_secret: 'mock-sk',
      security_token: 'mock-sts-token',
      bucket: 'mock-bucket',
      region: 'oss-cn-hangzhou',
      expiration: '2099-01-01T00:00:00Z',
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
    }),
  ),
);
app.post('/api/v1/oss/upload', (_req, res) => res.json(ok()));

// ═══════════════ Firmware ═══════════════

app.get('/api/v1/firmware/firmwares/latest', (_req, res) =>
  res.json(
    ok({
      version: '1.0.0',
      url: 'https://example.com/firmware/1.0.0.bin',
      md5: '0'.repeat(32),
      size: 1024,
      changelog: 'mock 固件，无更新',
      force_update: false,
      product_model: 'MINIBOT-X1',
    }),
  ),
);

// ═══════════════ Robot (Live) ═══════════════

// 声网拨号：给假 token，SDK 真连不通，仅让 UI 跑通
app.post('/api/v1/product/devices/live/dial', (_req, res) =>
  res.json(
    ok({
      app_id: 'mock-agora-app-id',
      token: 'mock-agora-token',
      channel: 'mock-channel',
      uid: 1001,
    }),
  ),
);

// ═══════════════ Log feedback ═══════════════
app.post('/v1/logs/feedback', (_req, res) => res.json(ok()));

// ═══════════════ 兜底：任何未定义路由也返回成功，app 永不因缺接口崩 ═══════════════
app.use((req, res) => {
  console.log(`  ⚠ 未定义路由，返回空成功 envelope: ${req.method} ${req.originalUrl}`);
  res.json(ok());
});

robot.loadProto().then(() => {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n✅ minibot mock server → http://0.0.0.0:${PORT}`);
    console.log(`   验证码万能码: ${SMS_CODE}`);
    console.log(`   app 端改 cloud_config.dart baseUrl 为 http://<本机IP>:${PORT}`);
    console.log(`   app 端改 robot ws url 为 ws://<本机IP>:${robot.WS_PORT || 9001}\n`);
  });
  robot.startWs();
  robot.startMqtt();
});

