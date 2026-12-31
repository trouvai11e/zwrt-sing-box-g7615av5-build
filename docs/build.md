# 构建与验收

## 固定输入

[versions.toml](../versions.toml) 固定 [SagerNet/sing-box](https://github.com/SagerNet/sing-box)、[fxfall/ZWRT](https://github.com/fxfall/ZWRT)、[SagerNet/sing-box-dashboard](https://github.com/SagerNet/sing-box-dashboard) 的完整提交号，以及 Linux amd64 Go、Zig 版本和摘要。四个 feeds 由锁定的 ZWRT 提交提供，获取后逐一检查 HEAD。Go 模块由 go.sum 校验。工具链归档、Rust crates、Ubuntu 软件包、OpenWrt 的下载镜像仍从各自的来源取得。构建需要联网。

更新时修改清单并审查上游差异，重验补丁、标签、版本字符串、工具链、机型与驱动。单独提交更新，不自动跟踪最新分支。Rust 工具链、Cargo.lock、CI Action 提交和行为规范工具的摘要也要一起复核。不要为使检查通过而改写已批准样例。

完整构建对 ZWRT 多取一次提交历史，用 `--filter=tree:0` 省去历史文件树和文件内容。临时跟踪分支仅指向锁定 SHA，供上游 `scripts/getver.sh` 计算修订次数。构建拒绝 `r0`、提交不匹配或镜像 `/etc/openwrt_release` 中修订号与描述不一致的产物。可在仓库根目录单独联网核对修订号。

```bash
cargo test --locked locked_zwrt_history -- --ignored --nocapture
```

## 可重现的检查

在空白检出中执行 README 的 Rust 检查和以下命令。

```bash
bash tests/defaults.sh
bash tests/draft.sh
```

前者模拟 UCI 与 procd 的边界，后者使用 Node.js、临时 Git 历史和模拟 gh 测试两种模式的标题、中文说明、续传、摘要异常和拒绝修改已发布版本。都不访问实际设备或发布接口。若已有大量构建缓存，可以用 git checkout-index 把暂存内容导出到新的干净目录再做规范检查。通过这些测试不能替代固件解包、上机或真实云端测试。

- 独立构建会检查自定义 Go 模块、静态 ARM64 ELF、完整标签、Cronet、版本、QEMU 配置、环回 HTTP 代理及诊断鉴权。完整构建再测官方静态文件与原生 API。
- 先按目标板生成无定制服务的救援环境，再单独叠加正式服务和 Prism 补丁构建升级包。每次运行使用独立工作目录，复用下载目录。WSL 和 CI 分别复用 `tmp/dl` 和 `tmp/ccache`。ccache 上限 2 GiB，CI 按运行架构与版本锁恢复最近一次缓存，每轮成功构建后保存新缓存。
- 解包检查 fwtool 支持机型、FIT、板级设备树、SquashFS、救援清单、ELF 一致性和微码。FIT 分区限 16 MiB。217 MiB 共享 UBI 区的 184 MiB 根文件系统上限为本仓保守策略，余量包含可写层、坏块和 UBI 开销，实际上限仍取决于设备状态。
- 独立运行 verify 复核交接，不替代镜像或 ELF 实测。工作流额外对比生成任务传出的清单摘要，写令牌只交给草稿步骤。
- 构建较长，先确认磁盘和内存。若托管运行器容量或时限不足，检查日志后调整构建资源，不能将失败运行的残留文件手动补入已验收目录。

## 版本适配记录

定制补丁基准为本地 sing-box-zxsec 提交 `aa21fc8118f372ceb6d30913a9d9e2fd9420ad86`。在 ZWRT 中使用 /dev/nnp。该驱动在 nnp_ctl_cdev.c 将原有 N 系列 ioctl 归一化至 V 系列。原生模式设置 SINGBOX_NO_PRISM_NFT，避免写入未由 Prism 创建的动态集合。原有硬件功能仍需实机验收。

若 WSL 允许创建无特权用户和网络命名空间，可对相同补丁源码构建的 Linux 本机程序执行 `unshare -Urn bash tests/namespace.sh /path/to/native-sing-box`。只在隔离空间使用合成网卡，不对宿主网络执行该测试。
