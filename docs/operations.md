# 运行与回退

## 无线稳定性

[板级配置](../common-files/etc/board.d/99-zz-g7615-wifi)预设 WPA2，不提供默认密码。[无线探测回调](../common-files/lib/wifi/g7615.sh)关闭新建的 2.4 GHz 和 5 GHz 设备与 AP，并标记为已初始化。这样 MT76 热插拔不会重新启用新设备，也会跳过同一分支的信道和带宽调整，使用无线生成器的初值。保留用户已设置的频段和密钥。

发布前分别冷启动救援和正式镜像，使用另一台设备从上电开始扫描两个频段。检查首次启动、无线重载和迟发现时没有意外开放的 AP，再检查设置密码后手动启用的频段能跨重启保留。若无法确认，停止发布。

- [当前 ZWRT 的 mt7915e](https://github.com/fxfall/ZWRT/blob/f22099acd62d6c5f49d6ad6ffd9b17e37de28762/package/kernel/mt76/Makefile#L235-L244) 通过 `wed_enable=Y` 接入 WED。锁定的 [mt76 驱动](https://github.com/openwrt/mt76/blob/d51a5f8f10cf69823c7a7711f8b856d868edade4/mt7915/mmio.c#L16-L18) 应用 ZWRT 补丁后没有旧参数 `zte_woe_en`。不迁移旧版 modules.d 和 modprobe.d 的覆盖文件。上游 [#255 的 G7615AV5 复测](https://github.com/fxfall/ZWRT/issues/255#issuecomment-7890320767) 和 [#297](https://github.com/fxfall/ZWRT/issues/297) 可作参考。真机启用无线后还需验证多客户端集中重连和持续上行。
- 新建双频配置默认设置 `he_bss_color_enabled=0`。[当前 hostapd](https://github.com/fxfall/ZWRT/blob/f22099acd62d6c5f49d6ad6ffd9b17e37de28762/package/network/services/hostapd/Makefile#L10-L14) 在颜色切换结束、信标更新失败时仍会将 `cca_in_progress` 置回 1，后续信标更新可能受阻。先关闭 BSS Color，保留 Wi-Fi 6。已有无线配置保持原值。升级驱动或 hostapd 后，复查颜色切换失败后的恢复逻辑，并在同频干扰下检查 `logread` 是否反复出现 `Cannot set beacons during CCA period`。

## 代理启用条件

原生服务使用 `/usr/libexec/sing-box-zxsec/sing-box`。系统命令 `/usr/bin/sing-box` 是指向该程序的软链接。独立安装时不要把 .gz 直接当作 ELF。正式固件已经集成内核，无需重复安装。

使用你自己审查过的配置和本地规则。在存放私人资料的设备上限制 `/etc/sb-data/` 的访问权限，审查备份内容，避免把它上传到代码仓或构建日志。布置配置前检查以下条件。

1. 使用原生 TUN，显式指定空闲策略路由表，避开 0 和旧配置可能占用的 2022、2023。例如 2024。检查下游接口、DNS 劫持、直连、FakeIP 与环路避免。测试文件只用于构建，示例地址不是可用的上游 DNS。
2. 原生 services 中的 api 监听当前 LAN 地址和 9095，设置独立的 `secret`，至少包含一个非空白字符。dashboard.enabled 为 true，dashboard.path 为 `/usr/share/sing-box-dashboard`，不指定远程下载。默认 fw4 规则只允许本机和默认 br-lan 网段访问此端口。按需进一步限制管理设备。若保留了其他网段，先同步调整访问规则。
3. 可选的 Clash 诊断控制器仅允许 `127.0.0.1:9090`，不托管面板。启用时必须设置 `experimental.clash_api.secret`。留空、只填空白字符或复用原生 API 密钥都会阻止服务启动。不要在外网暴露管理端口。
4. 在受控维护窗口运行下列检查。缺少资源、访问保护或有效配置时先查日志。不要通过删除校验或关闭防火墙解决问题。

```sh
sing-box version
sing-box check -D /etc/sb-data -c /etc/sb-data/profile.json
nft list chain inet fw4 sb_dashboard_guard
/etc/init.d/sb-native restart
logread -e sb-native
ip -4 rule
```

## 异常时

从保留的本地管理入口停止 `/etc/init.d/sb-native stop`，确认策略路由和 DNS 恢复。必要时禁用该服务的自启。保留上一个已验证固件、私人配置备份和设备对应的恢复资料。救援镜像只用于经核实的内存引导流程。不要把救援文件写入闪存。

## 可选的直连地址排除

只有当一个真实 IP 上的所有服务都允许直连时，才将它加入 TUN 的 [`route_exclude_address_set`](https://github.com/SagerNet/sing-box/blob/e154af25aba0511eb2d8efd89178c5e2ed619007/docs/configuration/inbound/tun.md#L522-L532)。排除发生在透明接管之前，可能影响所有客户端和路由器本机。匹配的连接不再经过后面的域名分流、广告拦截或强制代理规则，也可能不显示在面板里。不要排除 FakeIP 地址池、共享 CDN 地址或整份 `geoip-cn`。

先备份配置。下例只展示要合并的字段。保留现有 TUN 入站、规则集、DNS 和出站。将 `203.0.113.10/32` 换成你确认允许直连的一个真实公网地址。客户端解析目标域名时必须拿到这个地址，返回 FakeIP 时不会命中该集合。

```json
{
	"inbounds": [
		{
			"type": "tun",
			"auto_route": true,
			"auto_redirect": true,
			"route_exclude_address_set": ["direct-only"]
		}
	],
	"route": {
		"rule_set": [
			{
				"type": "inline",
				"tag": "direct-only",
				"rules": [{"ip_cidr": ["203.0.113.10/32"]}]
			}
		]
	}
}
```

按[代理启用条件](#代理启用条件)检查配置，在维护窗口重启服务。运行 `nft list chain inet sing-box prerouting`，确认对 `@inet4_route_exclude_address_set` 的 `return` 位于 TCP `redirect` 之前。用新连接测试目标地址，再核对未排除的网站仍按原规则代理或拦截。要撤销排除，恢复备份，重新检查并重启服务，再新建连接复测。

## 检查 NFQUEUE 预匹配

上述地址排除不需要 NFQUEUE。若配置使用 [`bypass` 动作](https://github.com/SagerNet/sing-box/blob/e154af25aba0511eb2d8efd89178c5e2ed619007/docs/configuration/route/rule_action.md#L51-L79)，请在启用 `auto_redirect` 的正式固件上核实预匹配。升级后原来未生效的规则可能开始绕过代理。先检查这些规则的范围和顺序，TCP 预匹配会在需要读取连接数据的 `sniff` 处停止。

```sh
apk info -e kmod-nft-queue
apk info -e kmod-nfnetlink-queue
nft list chain inet sing-box prerouting_prematch
cat /proc/net/netfilter/nfnetlink_queue
logread | grep -i nfqueue
```

检查预匹配链中的 `queue` 规则和对应队列的监听状态。若日志出现 `pre-match disabled`，先核对模块是否可用。选择不在本地直连网段、也未被地址集合排除的目标，分别测试一条预期绕过的连接和一条必须代理或拒绝的连接。核对队列计数和实际出站，避免把提前放行误判成 `bypass` 命中。

## 实机记录

### 核实 NNP 硬件转发

从局域网客户端持续访问目标，记下协议、源地址、源端口、目的地址和目的端口。替换下面的示例值，在路由器上对同一条连接重复采样。

```sh
nft list flowtable inet fw4 ft
grep -F 'src=192.168.10.2 dst=203.0.113.10 sport=45000 dport=443 ' /proc/net/nf_conntrack
zte-ops flow --json --filter '192.168.10.2:45000'
```

确认流表包含实际入、出口设备和 `flags offload`。连接跟踪中的 [`HW_OFFLOAD` 只保证至少一个方向](https://github.com/fxfall/ZWRT/blob/f22099acd62d6c5f49d6ad6ffd9b17e37de28762/target/linux/zte/patches-7.3/300-netfilter-flowtable-lifecycle.patch#L1063-L1068)已卸载。核对 `zte-ops` 输出中匹配同一连接的 `upstream` 与 `lan-routed` 记录。两个方向的 `packets` 和 `bytes` 都持续增加，才能确认双向硬件转发。记录以同一目的地址走 sing-box `direct` 时的结果作对照。

### 核实 SEC 和 kTLS

`/zxsec` 已移除 `direct_offload` 对象。直连卸载改用上面的 `zte-ops` 核实。监控代理外层 DSCP 打标时，改读顶层字段 `sqm_tunnel_qos_stamped`。它只统计成功打标的次数。

用[诊断脚本](../tests/check-zxsec.sh)比较同一进程产生测试流量前后的 SEC 操作数、kTLS 发送和接收计数及回退次数。将结果与驱动统计、吞吐和 CPU 使用情况一起记录。设备可用或成功启用 kTLS 都不能单独证明性能提升。

### 网络与回退

按冷启动、升级保留配置、重启和防火墙重载分别记录 WAN 获址、LAN DHCP 与 DNS、IPv6 出口、缺失配置时的直连行为、代理分流与退出后的恢复。在同一设备和线路上分别对比 GSO 开关及 SEC 软件回退前后的表现，记录内核日志。
