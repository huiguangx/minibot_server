#!/usr/bin/env bash
#
# ap.sh - 用 NetworkManager 开一个稳定的 2.4GHz Wi-Fi 热点(AP),
#         让别的机器人/设备连接到本机。
#
# 特点:
#   - shared 模式,自带 DHCP + DNS,设备连上自动拿 IP
#   - 本机固定网关 IP: 10.42.0.1
#   - 持久连接: 开机自启、掉线自动恢复
#   - 2.4GHz(bg 频段),兼容性最好
#
# 用法:
#   ./ap.sh up        启动热点(默认动作)
#   ./ap.sh down      停止热点
#   ./ap.sh status    查看热点状态和已连接设备
#   ./ap.sh restart   重启热点
#   ./ap.sh remove    彻底删除该热点连接配置
#
# 可用环境变量覆盖默认值:
#   AP_SSID   热点名     (默认 robot-ap)
#   AP_PASS   密码       (默认 robot12345, 至少 8 位)
#   AP_IFACE  无线网卡   (默认自动探测第一张 wifi 网卡)
#   AP_CHAN   信道       (默认 6)

set -euo pipefail

CON_NAME="robot-ap"
SSID="${AP_SSID:-MINIbot-test}"
PASS="${AP_PASS:-12345678}"
CHANNEL="${AP_CHAN:-6}"
GATEWAY_IP="10.42.0.1/24"

# --- 探测无线网卡 ---
detect_iface() {
    if [[ -n "${AP_IFACE:-}" ]]; then
        echo "$AP_IFACE"
        return
    fi
    nmcli -t -f DEVICE,TYPE device 2>/dev/null \
        | awk -F: '$2=="wifi"{print $1; exit}'
}

IFACE="$(detect_iface)"

require_iface() {
    if [[ -z "$IFACE" ]]; then
        echo "错误: 找不到无线网卡。请用 AP_IFACE=网卡名 指定。" >&2
        exit 1
    fi
}

# --- 创建/更新热点连接配置(幂等) ---
ensure_profile() {
    require_iface
    if [[ ${#PASS} -lt 8 ]]; then
        echo "错误: 密码至少 8 位 (当前: '${PASS}')" >&2
        exit 1
    fi

    if nmcli -t -f NAME connection show 2>/dev/null | grep -qx "$CON_NAME"; then
        echo "更新已存在的热点配置: $CON_NAME"
    else
        echo "创建热点配置: $CON_NAME"
        nmcli connection add type wifi ifname "$IFACE" con-name "$CON_NAME" \
            autoconnect yes ssid "$SSID" >/dev/null
    fi

    # 统一(重新)设置所有关键参数,保证幂等且稳定。
    # autoconnect no: AP 绝不自动开,只有手动跑 ./ap.sh up 才启动。
    nmcli connection modify "$CON_NAME" \
        connection.interface-name "$IFACE" \
        connection.autoconnect no \
        802-11-wireless.ssid "$SSID" \
        802-11-wireless.mode ap \
        802-11-wireless.band bg \
        802-11-wireless.channel "$CHANNEL" \
        802-11-wireless.powersave 2 \
        wifi-sec.key-mgmt wpa-psk \
        wifi-sec.proto rsn \
        wifi-sec.pairwise ccmp \
        wifi-sec.group ccmp \
        wifi-sec.psk "$PASS" \
        ipv4.method shared \
        ipv4.addresses "$GATEWAY_IP" \
        ipv6.method disabled >/dev/null
}

cmd_up() {
    ensure_profile
    echo "启动热点..."
    nmcli connection up "$CON_NAME" >/dev/null
    sleep 1
    cmd_status
}

cmd_down() {
    echo "停止热点..."
    nmcli connection down "$CON_NAME" >/dev/null 2>&1 || true
    echo "已停止。"
}

cmd_restart() {
    cmd_down
    sleep 1
    cmd_up
}

cmd_remove() {
    cmd_down
    nmcli connection delete "$CON_NAME" >/dev/null 2>&1 || true
    echo "已删除热点配置 $CON_NAME。"
}

cmd_status() {
    echo "=================================================="
    if nmcli -t -f GENERAL.STATE connection show "$CON_NAME" >/dev/null 2>&1; then
        local state
        state="$(nmcli -t -f GENERAL.STATE connection show --active "$CON_NAME" 2>/dev/null || true)"
        if [[ -n "$state" ]]; then
            echo "热点状态 : 运行中 ✅"
        else
            echo "热点状态 : 已配置但未运行"
        fi
    else
        echo "热点状态 : 未配置(先运行 ./ap.sh up)"
        echo "=================================================="
        return
    fi
    echo "SSID     : $SSID"
    echo "密码     : $PASS"
    echo "频段/信道: 2.4GHz / 信道 $CHANNEL"
    echo "网卡     : $IFACE"
    echo "本机 IP  : ${GATEWAY_IP%/*}  (机器人连上后访问这个地址)"
    echo "DHCP 段  : 10.42.0.2 - 10.42.0.254"
    echo "=================================================="
    echo "已连接设备:"
    if command -v iw >/dev/null 2>&1 && [[ -n "$IFACE" ]]; then
        local stations
        stations="$(iw dev "$IFACE" station dump 2>/dev/null | grep -c '^Station' || true)"
        echo "  当前 ${stations:-0} 台设备关联"
        iw dev "$IFACE" station dump 2>/dev/null | grep '^Station' | awk '{print "  - MAC: "$2}'
    fi
    echo "  DHCP 已分配 (MAC -> IP):"
    local leases="/var/lib/NetworkManager/dnsmasq-${IFACE}.leases"
    if [[ -r "$leases" ]]; then
        awk '{print "  - "$2" -> "$3}' "$leases"
    else
        echo "  (租约文件不可读,可用 sudo 查看 $leases)"
    fi
}

ACTION="${1:-up}"
case "$ACTION" in
    up)      cmd_up ;;
    down)    cmd_down ;;
    restart) cmd_restart ;;
    remove)  cmd_remove ;;
    status)  cmd_status ;;
    *)
        echo "用法: $0 {up|down|restart|status|remove}" >&2
        exit 1
        ;;
esac
