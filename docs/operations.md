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

## 实机记录

`/zxsec` 的 `direct_offload.npu_elements_submitted` 统计驱动成功接收的地址项，重复刷新也计入。锁定的 NNP 驱动按地址和 TTL 更新 `direct_ht`，接收路径命中时递增 `rx_direct_ht_hits`。该计数无法确认硬件转发，`npu_elements_synced` 保持为零。兼容字段 `elements_synced` 保持为零，程序不再向 Prism 写入 nftables 集合。验证硬件直连时，分别访问两个公网目的 IP，刷新其中一个，待请求的 TTL 到期后再次检查。每一步都需对照设备表项和实际转发结果。

按冷启动、升级保留配置、重启和防火墙重载分别记录 WAN 获址、LAN DHCP 与 DNS、IPv6 出口、缺失配置时的直连行为、代理直连与退出后的恢复。再在同一硬件、客户端、线路与配置下对比 SEC、kTLS、GSO、NPU 和软件回退。记录吞吐、CPU、内存、驱动返回和内核日志。QEMU 输出和单个计数器不能证明硬件命中。
