# ZWRT · ZXHN G7615AV5

本仓只构建 `zte/zx279133/zte_g7615av5`，适用于带 Wi-Fi 的中兴 ZXHN G7615AV5。Rust 管理固定版本、补丁、编译、产物检查与交接。上游源码、工具链、个人配置和二进制都不入库。

**刷机前先核对机型、硬件版本和恢复路径。** 构建成功不能证明设备可正常启动。正式镜像和临时救援镜像不能互换。本项目不执行刷写。

## 获取固件

在默认分支手动运行 Actions 中的 `G7615AV5`。推送与定时任务都不会启动构建。每个成功的手动运行对应一份 Release 草稿，需仓库维护者审查后自行发布。Actions 的独立内核也可单独下载。

| 模式 | 附件 |
| --- | --- |
| `sing-box` | `sing-box-linux-arm64-zxsec.gz`、`build-info.json`、`SHA256SUMS` |
| `full` | 上述附件和 `sysupgrade.bin`、`initramfs.itb`、`config.buildinfo` |

下载后在附件目录运行 `sha256sum -c SHA256SUMS`。以对应运行记录和源提交核对附件来源。上传失败时草稿可能不完整，重跑会核对已上传摘要并续传，不覆盖已公开版本。

## 选择插件

编辑 [configs/g7615av5.config](configs/g7615av5.config)，搜索中文用途或包名。删除所需组内 `CONFIG_` 前的 `# `，一起打开依赖和简体中文包，保留说明行。提交后手动运行 `full`。例如启用网页终端时，修改后应为

```ini
# 网页终端，仅供可信管理网络访问
CONFIG_PACKAGE_luci-app-ttyd=y
CONFIG_PACKAGE_luci-i18n-ttyd-zh-cn=y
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

## 首次启动

- LAN1（2.5G）作为 DHCP WAN。其余 LAN 口接入下游网络，默认网关和管理地址为 `192.168.10.1/24`。上游网络不能与此网段重叠。
- 保留 IPv6 内核功能，默认不启用 WAN6、前缀分配、RA、DHCPv6 和 NDP 代理。PON 沿用 ZWRT 默认行为。
- 正式固件内置特制 sing-box 与离线官方 Dashboard。Prism 保留，默认关闭。救援环境保留上游网络和恢复工具，不装入正式代理。
- 首刷没有私人节点。没有有效的 `/etc/sb-data/profile.json` 时仍按普通路由工作。原生 API、访问控制和有效配置就绪后，默认面板地址为 `http://192.168.10.1:9095/dashboard/`。不要把密钥放在链接里。
- 保留配置升级会沿用已有网络，不能据此假定管理 IP 已改变。首次迁移前检查旧 Prism 的自启、配置、DNS 与路由冲突，参见 [运行与回退](docs/operations.md)。

## 在 Ubuntu 24.04 构建

在大小写敏感的 Linux 文件系统工作，使用普通用户。需要 Git、sudo 和 rustup。先检查 [主机安装脚本](ci/host.sh)，它会通过 apt 安装构建依赖。rustup 使用仓库指定的工具链。Go 和 Zig 下载到项目临时目录，校验后使用。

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

## Contributors

- [trouvai11e](https://github.com/trouvai11e) 负责需求、行为规范审批、代码审查与发布。
- Codex 协助实现与测试。涉及的提交保留共同作者署名。
- `github-actions[bot]` 是手动工作流的自动化身份，负责构建、验证与创建草稿。

详见 [贡献与上游归属](CONTRIBUTORS.md)。
