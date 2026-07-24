#!/bin/bash
# 启动后端 mock,连接本地 mosquitto broker

# 本地 IP(如果 app 跑真机/模拟器,改成你 Mac 的局域网 IP,比如 192.168.x.x)
BROKER_HOST=localhost
BROKER_PORT=1883
ROBOT_SN=DEV-MINIBOT-000001

export MQTT_BROKER_URL="mqtt://${BROKER_HOST}:${BROKER_PORT}"
export ROBOT_SN="${ROBOT_SN}"

echo "🚀 启动后端 mock,连接 broker: ${MQTT_BROKER_URL}"
echo "   机器人 SN: ${ROBOT_SN}"
echo "   订阅 topic: /minibot/sub/${ROBOT_SN}"
echo "   响应 topic: /minibot/pub/{appId}"
echo

node server.js
