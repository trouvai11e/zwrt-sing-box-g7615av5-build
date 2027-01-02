# 中兴 ZXHN G7615AV5 的 ZWRT 固件与 sing-box

这份固件只适用于**带 Wi-Fi 的 ZXHN G7615AV5**（ZX279133）。固件内置针对这款芯片定制的 ARM64 版 sing-box、离线 Dashboard 和 LuCI 固件更新页。全新安装后可以先当普通路由器用，配置好自己的节点和规则后再启用代理。

**原厂系统不能按下面的步骤直接升级。** 如果设备仍在运行原厂系统，或你不确定引导方式和分区布局，先查阅 [ZWRT 的 G7615AV5 首刷与恢复指南](https://github.com/fxfall/ZWRT/blob/f22099acd62d6c5f49d6ad6ffd9b17e37de28762/docs/flashing/ttl-flash-g7615av5.md)。不要套用其他型号的分区参数。

## 下载与校验

打开 [Releases](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/releases)，在同一条正式发布的 **Assets** 中下载所需文件和 `SHA256SUMS`。升级固件请选择标签以 `g7615av5-full-` 开头的版本。标签末尾的数字是这次构建的运行 ID（Run ID）。

| 用途 | 文件 | 使用方法 |
| --- | --- | --- |
| 升级已有的 ZWRT | `sysupgrade.bin` | 在 LuCI 上传这个文件。固件已包含 sing-box，无需另装。 |
| 临时引导或救援 | `initramfs.itb` | 仅按机型指南载入内存。不要写入闪存或上传到升级页。 |
| 只取 sing-box | `sing-box-linux-arm64-zxsec.gz` | 校验后解压得到 Linux ARM64 可执行文件。压缩包不含固件、面板或个人配置。 |
| 核对构建来源 | `build-info.json`、`config.buildinfo` | 前者记录本仓提交和上游版本。后者是完整固件的构建配置。 |

只下载了 `sysupgrade.bin` 和 `SHA256SUMS` 时，在下载目录用 Linux 或 Git Bash 运行下列命令。确认输出 `sysupgrade.bin: OK` 或对应语言的成功提示。

```bash
grep '  sysupgrade\.bin$' SHA256SUMS | sha256sum -c -
```

在 Windows PowerShell 中，运行 `(Get-FileHash .\sysupgrade.bin -Algorithm SHA256).Hash`，与清单中同名文件的摘要核对，忽略字母大小写。校验其他单个文件时，将命令里的文件名换成实际下载的文件名。

如果下载了清单所列的全部文件，在 Linux 或 Git Bash 中运行 `sha256sum -c SHA256SUMS` 即可逐个校验。**缺少对应条目、摘要不符或机型检查失败时，停止升级。**

## 升级已有的 ZWRT

升级前把配置、节点和规则备份到电脑，准备好上一个可用固件和恢复方法。在设备上运行 `cat /tmp/sysinfo/board_name`，结果应为 `zte,g7615av5`。还要核对机身型号、硬件版本和分区布局。刷写和重启期间保持供电。

### 从旧项目迁移或手动上传

从 `trouvai11e/zwrt-g7615av5-build` 首次迁移时，建议全新安装。**取消保留配置会清除原有设置。** 提前记下需要重新安装的软件包。

1. 断开上联，用网线把电脑接到 LAN2、LAN3 或 LAN4，打开设备当前的 LuCI 管理地址。
2. 进入「系统 → 备份与升级」，上传已校验的 `sysupgrade.bin`。从旧项目迁移时取消勾选「保留配置」。检查通过后再确认刷写，切勿强制升级。
3. 等设备重启，让电脑重新获取 IP 地址。全新安装后手动打开 `http://192.168.10.1`，即使旧页面仍在等待重连。
4. 按[首次联网](#首次联网)设置管理密码和网络。只迁移需要的设置，避免整包恢复旧备份带回旧的网络、DNS 和 Prism 启动配置。

### 用本项目的在线更新

在 LuCI 的「固件更新」页检查新版本。[更新器](patches/zwrt/0002-fwupdate.patch)默认每天自动检查，只提示可用更新。它从本仓最近 100 条发布中选取符合条件且 Run ID 最大的完整正式版。即使 ZWRT 修订号相同，也可能收到更新提示。

安装窗口默认勾选「保留配置」。**点「下载并安装」前先确认备份和保留选项。** 设备会下载镜像，复核发布记录、文件大小和 SHA-256，运行 `sysupgrade --test`。检查通过后直接刷写并重启，不会再弹出一次确认。

## 首次联网

下表适用于全新安装的正式固件。救援镜像沿用上游网络设置。保留配置升级后，先尝试原管理地址。只有[启动脚本](files/etc/uci-defaults/98-g7615-firstboot)读到旧配置中的 `zte_onu_net_init=1` 时，才会跳过本项目的[网络、主机名和主题初始化](files/etc/uci-defaults/99-zz-g7615)。

| 项目 | 全新安装的设置 |
| --- | --- |
| 管理 | 主机名 `Trouvai11e`，LuCI 默认主题 Argon，管理地址 `http://192.168.10.1` |
| 下联 | LAN2、LAN3、LAN4，网关 `192.168.10.1/24`，提供 DHCPv4 |
| 上联 | LAN1 用作 WAN，通过 DHCP 获取 IPv4 地址。上游网段需与 `192.168.10.0/24` 错开。 |
| IPv6 | 默认不配置 WAN6，LAN 关闭 RA、DHCPv6 和 NDP 代理。 |
| [无线网络](patches/zwrt/0003-wireless.patch) | `ZWRT-2.4G` 和 `ZWRT-5G` 默认关闭，预选 WPA2-PSK，未设置无线密码。 |

1. 保持有线直连，用 `root` 登录 LuCI，在「系统 → 管理权」设置管理密码。
2. 在「网络 → 无线」编辑需要的频段。先设置无线密码，保存并应用，再手动启用该频段。
3. 用作主路由时，将上联网线接入 LAN1，检查 WAN 地址和客户端 DNS。

用作旁路由时，给 LAN 分配主网段内未占用且在 DHCP 地址池外的静态地址，网关和 DNS 指向主路由。**先关闭本机 LAN 的 DHCP 服务，再通过 LAN 口接入现网。** 对需要走旁路由的客户端，将默认网关设为旁路由的新 LAN 地址。

## 启用 sing-box

固件不含私人节点。开机时，如果 `/etc/sb-data/profile.json` 缺失或为空，[原生服务 `sb-native`](files/etc/init.d/sb-native) 就跳过代理启动。离线面板随固件安装，服务启动后才能通过浏览器访问。

1. 停止 Prism 并关闭它的启用开关。固件默认禁用 Prism 自启，但升级保留的旧配置仍可能启用它。两套服务不能同时运行。
2. 如果 `/etc/sb-data/` 不存在，先创建目录并限制访问权限。将自己的配置保存到 `/etc/sb-data/profile.json`，备齐引用的本地规则文件。为 TUN 显式设置未占用的 `iproute2_table_index`，避开 `0`、`2022` 和 `2023`。
3. 在 `services` 中配置 `type` 为 `api` 的服务。`listen` 填当前 LAN 地址，`listen_port` 填 `9095`。设置独立的 `secret`，不能留空或只填空白字符。将 `dashboard.enabled` 设为 `true`，`dashboard.path` 设为 `/usr/share/sing-box-dashboard`，不配置远程下载。
4. 若改过 LAN 地址，同步修改 [9095 端口访问规则](files/etc/nftables.d/70-sb-dashboard.nft)中的源网段和目标地址，重载防火墙。保留有线管理连接，在设备上检查配置和防火墙。

```sh
sing-box check -D /etc/sb-data -c /etc/sb-data/profile.json
nft list chain inet fw4 sb_dashboard_guard
```

确认配置检查成功。核对防火墙输出中允许的源网段、目标地址和末尾的 `tcp dport 9095 drop` 规则，再运行 `/etc/init.d/sb-native restart`。

面板默认地址为 `http://192.168.10.1:9095/dashboard/`，改过 LAN 地址时替换其中的 IP。只在受信任的管理网络访问面板，不要把密钥放进网址。

### 连接异常时

| 现象 | 先检查什么 |
| --- | --- |
| 服务未启动 | 运行 `logread -e sb-native`。按日志核对 Prism 状态、TUN 路由表、API 密钥和本地规则文件。 |
| 面板打不开 | 对照 LAN 地址检查 API 监听和防火墙规则。保护链只限制访问，不会主动开放端口。 |
| 启用代理后无法联网 | 通过本地管理连接运行 `/etc/init.d/sb-native stop`，检查客户端 DNS 和路由是否恢复。 |

详见[代理启用条件与回退方法](docs/operations.md#代理启用条件)。`/etc/sb-data/` 在[升级保留清单](files/lib/upgrade/keep.d/sb-native)中。分享备份或日志前，移除节点、密钥和个人信息。

### sing-box 的优化与实机验证

应用 [ZXSEC 补丁](patches/sing-box/0001-zxsec.patch)后，sing-box 会探测 `/dev/zx279133-sec`。支持的 AES 运算可交给 SEC，设备不可用时走软件路径。

- Shadowsocks 和 Shadowsocks 2022 的 TCP 出站连接使用受支持的 AES-GCM 算法时，可在握手后批量处理数据。
- 兼容的 Go TLS 连接协商到 TLS 1.3 和 AES-GCM 后，可尝试用 Linux kTLS 发送数据。
- Linux TUN 根据协议栈和 MTU 决定是否启用分段卸载（GSO）。程序还会根据系统内存设置 Go 垃圾回收和内存软上限的默认值，显式配置和环境变量优先。

[NNP 适配补丁](patches/sing-box/0002-zwrt-nnp.patch)允许原生服务通过 `/dev/nnp` 提交符合条件的公网直连地址。若已检查的路由规则还依赖来源、端口或域名，sing-box 会跳过按目的 IP 缓存直连结果。

仓库基线中的 ZWRT 驱动通过 [`DIRECT_BATCH` 接收地址](https://github.com/fxfall/ZWRT/blob/f22099acd62d6c5f49d6ad6ffd9b17e37de28762/package/kernel/nnp/src/nnp_ctl_cdev.c#L2546-L2573)，在[收包时统计地址表命中次数](https://github.com/fxfall/ZWRT/blob/f22099acd62d6c5f49d6ad6ffd9b17e37de28762/package/kernel/nnp/src/nnp_ctl_cdev.c#L2736-L2761)。提交成功或计数增加都不能证明数据包已由硬件转发。

如需验证，按[实机记录](docs/operations.md#实机记录)对比同一线路和配置下的吞吐量、CPU 占用及驱动计数。已启用本机 Clash 诊断接口时，可用[诊断脚本](tests/check-zxsec.sh)比较测试流量前后的 `/zxsec` 快照。诊断接口只允许 `127.0.0.1:9090`，密钥须与面板 API 的密钥不同。

## 自行构建

本仓只构建 `zte/zx279133/zte_g7615av5`。在 Ubuntu 24.04 x86_64 主机上，用普通用户将仓库克隆到区分大小写的文件系统。先准备 Git、sudo 和 rustup。[依赖脚本](ci/host.sh)会通过 apt 安装软件包。在仓库根目录按需选择一组命令。

| 目标 | 安装依赖 | 构建 |
| --- | --- | --- |
| 完整固件，含独立程序 | `bash ci/host.sh full` | `cargo run --locked --release -- build full` |
| 仅构建 sing-box | `bash ci/host.sh core` | `cargo run --locked --release -- build sing-box` |

构建成功后，终端会输出本次 `dist/` 目录下的 `SHA256SUMS` 路径。修改插件时，按[机型配置](configs/g7615av5.config)中的中文分组启用所需软件包、依赖和语言包，再执行 `full` 构建。`# @sysupgrade` 之后的选项只用于正式镜像。

[Build](.github/workflows/build.yml) 计划每天北京时间 08:00 在本仓 `main` 上检查 sing-box 正式版和 ZWRT 默认分支。首次没有基线或任一上游有更新时，工作流会构建完整固件，成功后创建发布草稿。只有本仓代码变化时，需手动触发构建。

手动构建可选 `pinned` 或 `latest`。前者使用 [versions.toml](versions.toml)，后者检查 sing-box 最新 Release 版，完整构建还会检查 ZWRT 默认分支。实际用到的提交以该次 `build-info.json` 为准。

在 Actions 下载完整固件时选择 `firmware-<Run ID>`。这个包已包含同次构建的 sing-box。`core-<Run ID>` 有自己的校验清单，请分开解压。

[Publish](.github/workflows/publish.yml) 默认只核验原构建。发布前须完成实机验收并确认回退方案。工作流参数、构建记录和发布条件见[构建与验收](docs/build.md)。

## 上游与许可

再分发前，请根据 `build-info.json` 中记录的上游提交，核对各组件的许可条款。

- [sing-box](https://github.com/SagerNet/sing-box) 的[许可声明](licenses/sing-box.txt)包含 GPL 条款和名称使用限制。定制改动见 [sing-box 补丁目录](patches/sing-box)。
- [sing-box Dashboard](https://github.com/SagerNet/sing-box-dashboard) 的静态资源随附 `licenses` 目录。
- [ZWRT](https://github.com/fxfall/ZWRT) 的组件各有许可。预编译 NNP 微码及配套清单适用[单独的非商业使用与分发条款](https://github.com/fxfall/ZWRT/blob/f22099acd62d6c5f49d6ad6ffd9b17e37de28762/package/firmware/zte/LICENSE.nnp-firmware)。再分发时须保留原始微码、许可文件和版权声明。
