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
