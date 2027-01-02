# ZWRT · sing-box · ZXHN G7615AV5

本仓只构建 `zte/zx279133/zte_g7615av5`，适用于带 Wi-Fi 的中兴 ZXHN G7615AV5。Rust 管理固定版本、补丁、编译、产物检查与交接。上游源码、工具链、个人配置和二进制都不入库。

**刷机前先核对机型、硬件版本和恢复路径。** 构建成功不能证明设备可正常启动。正式镜像和临时救援镜像不能互换。本项目不执行刷写。

## 针对 ZX279133 的 sing-box 优化

本仓从 [versions.toml](versions.toml) 锁定的 [sing-box](https://github.com/SagerNet/sing-box) 正式版构建 ARM64 静态程序，应用 [ZXSEC 补丁](patches/sing-box/0001-zxsec.patch)。正式固件内置这份程序和官方离线 Dashboard。单独下载的内核与同一次完整构建使用相同的二进制文件。

用 `node ci/upstream.cjs discover` 查询最新正式版和 ZWRT 默认分支的提交。命令仅读取上游并输出 JSON。依赖、锁定规则和验证步骤见[版本检查](docs/build.md#版本检查)。

[Check upstream versions](.github/workflows/updates.yml) 每日分别查询两个上游，也可以从 `main` 手动预览。按[自动升级 PR](docs/build.md#自动升级-pr)启用后，发现更新会分开创建只修改版本清单的 PR，并对新提交执行只读基础验证。不会自动编译产品、合并或发布。

| 处理环节 | G7615AV5 上的行为 |
| --- | --- |
| 硬件加解密 | 启动时探测 `/dev/zx279133-sec`。受支持的 AES 运算可交给 BTTL SEC 引擎。小数据块按阈值走软件路径，设备不可用时回退到软件实现。 |
| TLS 传输 | 对满足条件的 TCP、TLS 1.3 和 AES-GCM 连接尝试使用 Linux kTLS 发送数据，减少用户态处理。是否生效取决于内核、驱动和实际协商的算法。 |
| Shadowsocks | 兼容的 AEAD 和 AEAD-2022 连接沿用原协议握手，握手完成后可批量提交数据块，减少中间拷贝与系统调用。 |
| NNP 直连请求 | sing-box 仅在公网目的 IP 足以确定直连出口时通过 `/dev/nnp` 批量提交地址，排除内网和 FakeIP。[锁定驱动的 DIRECT_BATCH](https://github.com/fxfall/ZWRT/blob/f22099acd62d6c5f49d6ad6ffd9b17e37de28762/package/kernel/nnp/src/nnp_ctl_cdev.c#L2546-L2573) 按地址和 TTL 更新 `direct_ht`。接收路径命中时[只增加计数](https://github.com/fxfall/ZWRT/blob/f22099acd62d6c5f49d6ad6ffd9b17e37de28762/package/kernel/nnp/src/nnp_ctl_cdev.c#L2736-L2761)，不能据此确认硬件转发。 |
| TUN 收发 | Linux 下根据协议栈和 MTU 自动选择 GSO 分段卸载，减少逐包处理。配置中无需添加已移除的 `gso` 字段。 |
| 内存管理 | 读取系统内存，为小内存设备调整 Go 垃圾回收频率与内存软上限。显式配置和环境变量优先。例如识别为 512 MiB 档时，默认使用 `GOGC=50` 和 56 MiB 软上限。 |

**如何确认加速生效**　先在 LuCI 的中兴诊断页面观察 NPU 路径和计数器，再结合 `logread | grep ZXSEC` 检查硬件探测及回退记录。若已配置受保护的本机诊断接口，可进一步核对 kTLS 和直连计数器，见[运行与回退](docs/operations.md)。实际吞吐量受节点协议、路由规则、驱动和链路限制，需在真机上测量。

原生服务设置 `SINGBOX_NO_PRISM_NFT=1`，保留 NNP 直连请求，跳过 Prism 的动态 nftables 集合。首次启动时 Prism 默认关闭。用户提供有效配置后，sing-box 才会接管计划内的流量。

Prism 的动态直连集合按目的 IP 匹配。若命中规则或之前检查过的规则依赖来源、端口、协议或域名，sing-box 会按原策略转发并跳过全局缓存。Prism 默认生成的 DNS 和 Clash 模式规则也会触发这一限制。

## 获取固件

测试升级 PR 时，从 `main` 手动运行 [Build Candidate](.github/workflows/candidate.yml)，填写 PR 编号并选择模式。只接受同仓库单独更新一项上游的版本清单。候选产物带有独立验收报告，草稿标题以 `[Candidate #编号]` 开头。请勿直接发布候选草稿。详见[候选验收与回退](docs/build.md#候选验收与回退)。

候选通过实机验收并获准合并后，升级 PR 用 **Create a merge commit**。随后从 `main` 手动运行 [Publish Candidate](.github/workflows/promote.yml)，输入原构建 Run ID，默认只核验。另获正式发布批准后，同时确认验收和发布即可公开原草稿，保留已测试附件。详见[原样发布候选](docs/build.md#原样发布候选)。

普通构建在默认分支手动运行 Actions 中的 `G7615AV5`。推送与定时任务都不会启动固件或 sing-box 编译。面向 `main` 的 PR 运行只读的 `Project Validation`，检查构建工具、脚本和上游标签。每个成功的手动构建对应一份 Release 草稿，需仓库维护者审查后自行发布。Actions 的独立内核也可单独下载。

| 模式 | 附件 |
| --- | --- |
| `sing-box` | `sing-box-linux-arm64-zxsec.gz`、`build-info.json`、`SHA256SUMS` |
| `full` | 上述附件和 `sysupgrade.bin`、`initramfs.itb`、`config.buildinfo` |

下载后在附件目录运行 `sha256sum -c SHA256SUMS`。以对应运行记录和源提交核对附件来源。上传失败时草稿可能不完整。普通主分支构建重跑时核对已上传摘要并续传，不覆盖已公开版本。候选构建请重新手动发起独立运行，保留原运行用于排查。

### 发布标题、Tag 和系统版本

| 模式 | 标题示例 | Tag |
| --- | --- | --- |
| 完整固件 | ZWRT G7615AV5 · 2027.01.01 · sing-box v1.14.13 · Build 1 | `g7615av5-full-<GITHUB_RUN_ID>` |
| 独立内核 | sing-box v1.14.13 ZXSEC · ARM64 · 2027.01.01 · Build 2 | `g7615av5-sing-box-<GITHUB_RUN_ID>` |

创建草稿和成功续传时，标题日期按当次执行的北京时间计算。运行 `Publish Candidate` 正式发布时，工作流会按发布当天的北京时间重新生成标题。Build 和 Tag 分别沿用原构建工作流的运行序号 `GITHUB_RUN_NUMBER` 和运行 ID `GITHUB_RUN_ID`。重跑同一次工作流沿用原 Tag，新触发一次会获得新 Tag。

[中文发布说明](ci/release-notes.cjs) 从已验收的 `build-info.json` 读取组件版本，附上构建记录和源码链接。按同一模式的上一个正式版列出最近 12 条主线提交及完整比较链接。首次发布附提交历史，完整固件另含迁移、无线初始化、已知限制和微码许可说明。仅普通主分支构建可在核对附件和说明后手动点击 **Publish release**。

LuCI 系统版本使用锁定 ZWRT 源码的真实修订号。构建会核对镜像中的版本文本。在线升级仍比较完整固件 Tag 的 Run ID。

## 选择插件

编辑 [configs/g7615av5.config](configs/g7615av5.config)，搜索中文用途或包名。删除所需组内 `CONFIG_` 前的 `# `，一起打开依赖和简体中文包，保留说明行。提交后手动运行 `full`。网页终端默认开启。要加装定时唤醒插件，可将对应两行改为

```ini
# 定时唤醒局域网设备
CONFIG_PACKAGE_luci-app-timewol=y
CONFIG_PACKAGE_luci-i18n-timewol-zh-cn=y
```

文件按固定版本的 G7615AV5 目标整理，178 个 LuCI 应用中内置 12 个，包括 CPU 调频、防火墙、软件包管理、Prism、FTTR、PON、中兴硬件 SQM、NPU 诊断、固件更新、网页终端、文件管理器和网络唤醒。Prism 和 SQM 整形默认关闭。另有 7 个主题、8 个管理模块、29 个协议插件以及常用工具。

| 查找内容 | 配置分组 |
| --- | --- |
| 默认组件、主题、终端测速工具、USB 存储 | 01–05 |
| 中兴诊断与 IPTV、在线升级、终端、文件管理、网络唤醒、统计 | 06–08 |
| 多 WAN、流量管理、DNS、无线和蜂窝认证 | 09–12 |
| VPN、远程访问、网络共享、下载、组播和外设 | 13–17 |
| 其他代理、管理模块和协议 | 18–20 |

默认配置保留单一特制内核与官方面板。另选代理插件可能引入其他内核或争用端口、DNS 与路由。分隔标记 `# @sysupgrade` 后的选项只影响正式镜像。Kconfig 接受选项后，仍要检查编译结果与实机兼容性。

## 固件在线升级

在 LuCI 的固件更新页可立即检查或打开每天一次的自动检查。固定查询 [本仓 Releases](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/releases)。只提示更新，下载与安装需要手动确认。草稿、预发布、独立内核和救援包都不会成为更新候选。

- 正式发布时保留工作流生成的 `g7615av5-full-<GITHUB_RUN_ID>` 标签和附件名 `sysupgrade.bin`。仅在确认固件与硬件兼容后发布。请勿将旧代码重编后作为新版本发布。
- 取最近 100 条发布中符合规则且运行 ID 最大的完整固件。按运行 ID 的数值比较，避免同一 ZWRT 修订号导致漏报。本地构建标记为 0，任何符合条件的云端正式版都可提示升级。
- 检查器核对设备标识 `zte,g7615av5`、发布状态、附件来源、大小与 GitHub 返回的 SHA-256。提交安装前重新检查在线记录与本地文件，并运行 `sysupgrade --test`。如果网络不可用、正式版被撤回或校验失败，停止升级。
- 首次启动默认 Argon，保留 Design 和 Bootstrap。保留配置升级沿用已选主题。网页终端默认使用 LAN 和系统登录，请先配置管理密码。

## 从旧版 ZWRT 全新迁移

已运行 `trouvai11e/zwrt-g7615av5-build` 的带 Wi-Fi 版 G7615AV5 可按以下步骤准备。全新升级会丢弃旧配置和自行安装的软件，保留引导程序和无线校准数据。

1. 先将旧配置、私人节点和规则另存到电脑，备好旧固件和恢复方法。核对 `cat /tmp/sysinfo/board_name` 为 `zte,g7615av5`，确认机型和闪存布局匹配。
2. 下载本仓同一次 `full` 构建的 `sysupgrade.bin`，对照 `SHA256SUMS` 核对 SHA-256。不要刷入救援用的 `initramfs.itb` 或独立 sing-box 压缩包。
3. 断开上联，电脑用网线直连 LAN2–4 中的一个。在旧 LuCI 的「系统 → 备份与升级」上传镜像，取消勾选「保留配置」。遇到兼容性或校验错误就停止，切勿强刷。刷写期间保持供电，重启后让电脑重新获取地址。
4. 按下节设置管理密码和无线加密，再接入现网。只手动迁移需要的设置，避免整包恢复旧备份带回旧版网络、Prism 和启动脚本。

## 首次启动

**正式固件全新安装后，主机名为 `Trouvai11e`，双频 Wi-Fi 默认关闭。** [无线初始化补丁](patches/zwrt/0003-wireless.patch) 为 2.4 GHz 和 5 GHz 分别预设 `ZWRT-2.4G` 和 `ZWRT-5G`，预选 WPA2-PSK，不内置密码。保留配置升级会沿用已有的主机名和无线设置。救援镜像沿用上游设置。

1. 电脑用网线直连 LAN2–4 中的一个，打开 `http://192.168.10.1`。用初始无密码的 `root` 登录，先在「系统 → 管理权」设置管理密码。
2. 进入「网络 → 无线」，编辑需要的频段，在「无线安全」中设置独立的强密码，保存并应用。
3. 回到无线概况，手动启用已设置密码的频段。设置管理密码不会自动开启 Wi-Fi。无线稳定性参数见[运行与回退](docs/operations.md#无线稳定性)。

- LAN1（2.5G）作为 DHCP WAN。其余 LAN 口接入下游网络，默认网关和管理地址为 `192.168.10.1/24`。上游网络不能与此网段重叠。
- LAN 默认提供 DHCPv4。若用单臂旁路由，在接入主路由前先将 LAN 地址改为主网段内未占用且不在 DHCP 地址池中的静态地址，网关和 DNS 指向主路由，关闭本机 LAN 的 DHCP 服务。通过 LAN 接入，按需将客户端网关指向旁路由。
- 保留 IPv6 内核功能，默认不启用 WAN6、前缀分配、RA、DHCPv6 和 NDP 代理。PON 沿用 ZWRT 默认行为。
- 正式固件内置特制 sing-box 与离线官方 Dashboard。Prism 保留，默认关闭。救援环境保留上游网络和恢复工具，不装入正式代理。
- 首刷没有私人节点。没有有效的 `/etc/sb-data/profile.json` 时仍按普通路由工作。原生 API、访问控制和有效配置就绪后，默认面板地址为 `http://192.168.10.1:9095/dashboard/`。修改 LAN 地址后，同步调整配置中的 API 监听地址和 [9095 端口访问规则](files/etc/nftables.d/70-sb-dashboard.nft) 中的源网段与目标地址。不要把密钥放在链接里。
- 保留配置升级会沿用已有网络，不能据此假定管理 IP 已改变。首次迁移前检查旧 Prism 的自启、配置、DNS 与路由冲突，参见 [运行与回退](docs/operations.md)。

## 在 Ubuntu 24.04 构建

默认打开 ccache，上限为 4 GiB。WSL 复用 `tmp/dl` 和 `tmp/ccache`。GitHub Actions 分开恢复已验证的源码包和编译缓存。完整构建的 Summary 显示各阶段耗时、缓存和磁盘用量。

救援镜像和正式镜像各执行一轮源码下载。每次 `make download` 限时 15 分钟，超时或明确的临时网络故障最多重试一次。`make world` 首次失败就停止。排障时先看[下载、编译和缓存](docs/build.md#下载编译和缓存)。

在大小写敏感的 Linux 文件系统工作，使用普通用户。需要 Git、sudo 和 rustup。先检查 [主机安装脚本](ci/host.sh)，它会通过 apt 安装构建依赖。rustup 使用仓库指定的工具链。构建器将工具链下载到项目临时目录并校验。`full --core-from` 复用已构建的内核，只需准备 Go，跳过 Zig 下载和解压。

```bash
bash ci/host.sh full
cargo fmt --check
cargo check --locked --all-targets
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
bash ci/spec.sh
cargo run --locked --release -- build sing-box
cargo run --locked --release -- build full
```

仅编内核时可用 `bash ci/host.sh core`。每次成功都会在标准输出打印本轮 `dist/` 内的清单路径，日志走标准错误。用 `build full --core-from DIR` 复用同一提交生成的独立包。用 `verify full DIR` 或 `verify sing-box DIR` 只读复核交接目录。DIR 内不可混入其他文件。

先在干净工作区执行 [批准的规范样例](spec/REVIEW.md)。临时目录中的第三方源码也可能被 rust-anything 扫描，不要修改它来绕过检查。参见 [CLI 规范](spec/SPEC.md)、[真实构建验收](spec/ACCEPTANCE.md) 和 [维护指南](docs/build.md)。

## 上游与许可

- [sing-box](https://github.com/SagerNet/sing-box/tree/e154af25aba0511eb2d8efd89178c5e2ed619007) 和 [定制内核许可](licenses/sing-box.txt)。保留补丁中的原始版权与 SPDX 信息。
- [ZWRT](https://github.com/fxfall/ZWRT/tree/f22099acd62d6c5f49d6ad6ffd9b17e37de28762) 和其中的 Prism、OpenWrt 组件依各自许可证分发。
- [官方 Dashboard](https://github.com/SagerNet/sing-box-dashboard/tree/32dbf1c247447a3bfd972c9f545c661ae12e7e56) 的静态资源与 licenses 目录一同打包。
- ZWRT 的 NNP 微码另有[非商业分发条款](https://github.com/fxfall/ZWRT/blob/f22099acd62d6c5f49d6ad6ffd9b17e37de28762/package/firmware/zte/LICENSE.nnp-firmware)。保留原二进制、配套清单和声明。该提交的顶层与 `zx279133` 子目录清单中，两份微码的 SHA-256 均一致。构建时用顶层 `SHA256SUMS` 校验镜像中的微码。公开发布前应核对所有组件的源码、声明和分发义务。
