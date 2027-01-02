# 构建与验收

## 固定输入

[versions.toml](../versions.toml) 固定 [SagerNet/sing-box](https://github.com/SagerNet/sing-box)、[fxfall/ZWRT](https://github.com/fxfall/ZWRT)、[SagerNet/sing-box-dashboard](https://github.com/SagerNet/sing-box-dashboard) 的完整提交号，以及 Linux amd64 Go、Zig 版本和摘要。四个 feeds 由锁定的 ZWRT 提交提供，获取后逐一检查 HEAD。Go 模块由 go.sum 校验。工具链归档、Rust crates、Ubuntu 软件包、OpenWrt 的下载镜像仍从各自的来源取得。构建需要联网。

## 版本检查

在项目根目录用 Node.js 18.15.0 或更新版本（[运行器使用 `fs.statfsSync`](https://nodejs.org/download/release/v18.20.8/docs/api/fs.html#fsstatfssyncpath-options)）、Git 和已认证的 GitHub CLI 运行只读查询。

```bash
node ci/upstream.cjs discover
```

命令遍历 SagerNet 发布记录，按数值选出最高的 `vX.Y.Z`，排除草稿和预发布版，再解析轻量标签或附注标签对应的提交。同时从 fxfall/ZWRT 的远端 HEAD 读取默认分支和提交。成功时输出 `sing_box.version`、`sing_box.commit`、`zwrt.branch` 和 `zwrt.commit`。任一查询失败会退出，不输出部分结果，不写入仓库。

手动调整仓库基线时，sing-box 要同步更新不带 `v` 的版本号和完整提交号，ZWRT 只修改提交号。构建器在下载工具链前用 Node.js 和 Git 核对官方标签与锁定 SHA，网络失败或不一致时停止。单独联网复核锁定标签无需编译 sing-box 或固件。

```bash
cargo test --locked --bin zwrt-build tests::locked_sing_box_tag -- --exact --ignored
```

### 每日构建

[Build](../.github/workflows/build.yml) 每天 UTC 00:00 在 `main` 解析一次两个上游。比较上次成功的 `full + latest` 记录，有一项或两项更新都只执行一次完整构建。定时任务错过或构建失败，下次检查会重新比较。只有项目代码变化时，请手动发起构建。

- `latest` 选择最高正式版 sing-box 和 ZWRT 默认分支 HEAD。拒绝标签改指及 ZWRT 历史回退或分叉。独立内核只查询 sing-box。
- `pinned` 读取仓库的 `versions.toml`。两种手动模式都直接构建，可关闭缓存。独立内核和 `pinned` 记录不会覆盖每日基准。
- 只有构建工作区的 sing-box 版本、提交和 ZWRT 提交可以变化。两项编译作业在计算缓存键前校验同一份清单和项目提交。无需升级分支、自动 PR 或额外仓库令牌。
- 成功创建草稿后，工作流保存 `build-record.json`。找不到有效的历史记录时，尝试读取已发布完整固件的 `build-info.json` 并核验摘要。首次无基线则构建一次。查询失败会报错。

### 主线构建草稿续传

如果 `main` 上的 [Build](../.github/workflows/build.yml) 已完成编译，但草稿上传中断，请在原运行中选择 **Re-run failed jobs**。续传只支持复用原构建产物。脚本会清理同名的 `starter` 残留并重新上传，已完成的附件必须与原文件大小和摘要一致。

不要选择 **Re-run all jobs**。重新编译的镜像摘要可能变化，续传会拒绝覆盖已有附件。需要重新编译时，请用 **Run workflow** 新建一次运行。

### 版本与构建信息

程序版本为 `X.Y.Z-zxsec-<本仓提交前12位>`。构建信息中 `versions.sing_box.commit` 指向上游源码，`commit` 指向本仓构建提交。Dashboard 和发布说明都核对完整程序版本。复用内核时请提供同次构建的附件，旧清单缺少版本字段会被拒绝。

每次升级都要重验 sing-box 补丁、标签、版本字符串、工具链、机型与驱动。Rust 工具链、Cargo.lock、CI Action 提交和行为规范工具的摘要也要一起复核。不要为使检查通过而改写已批准样例。

完整构建对 ZWRT 多取一次提交历史，用 `--filter=blob:none` 保留历史目录树，省去历史文件内容。临时跟踪分支仅指向锁定 SHA，供上游 `scripts/getver.sh` 计算修订次数。获取源码后会禁用 Git 传输并在 `package/base-files` 运行一次 `git rev-list --count HEAD .`，确认上游计算包版本时无需临时联网拉取目录树。构建拒绝 `r0`、提交不匹配或镜像 `/etc/openwrt_release` 中修订号与描述不一致的产物。可在仓库根目录单独联网核对修订号。

```bash
cargo test --locked locked_zwrt_history -- --ignored --nocapture
```

## 可重现的检查

编写、修改或审查测试前，请先阅读[测试准则](../TESTS.md)。命令行规范样例中的输出和退出码属于[已批准的接口契约](../spec/SPEC.md)，修改前请核对[逐例审查表](../spec/REVIEW.md)。

在干净检出中运行与 PR 相同的工具和脚本检查。规范检查脚本支持 Linux x86_64 和 ARM64，通过 HTTPS 下载工具并核对固定的 SHA-512 摘要。

```bash
bash ci/validate.sh
```

除 Rust 检查与规范样例外，`ci/validate.sh` 还会运行下列测试。

- ShellCheck 检查 `ci/`、`tests/` 和 `common-files/` 中的 Shell 脚本，`test-check-zxsec.sh` 离线核对设备探测和计数器变化。
- `upstream.cjs`、`previous.cjs` 和 `runner.cjs` 检查上游决策、历史记录与资源保护。
- `test-smoke-zxsec.sh` 用 QEMU 替身检查完整版本。`defaults.sh` 模拟 UCI 与 procd，检查启动条件。
- `draft.sh` 与 `release.cjs` 使用本地 Git 历史及模拟 GitHub 接口，验证上传、续传、核验与正式发布。
- `ci-build.sh` 用模拟构建器检查两种模式的清单交接、旧目录干扰和内核不一致。

这些测试不访问实际设备或发布接口。若已有大量构建缓存，可以用 git checkout-index 把暂存内容导出到新的干净目录再做规范检查。通过这些测试不能替代固件解包、上机或真实云端测试。

- 独立构建会检查自定义 Go 模块、静态 ARM64 ELF、完整标签、Cronet、版本、QEMU 配置、环回 HTTP 代理及诊断鉴权。完整构建再测官方静态文件与原生 API。
- [构建器](../src/firmware.rs)不修改 ZWRT 跟踪文件。只写构建配置，在新建的 `files/` 下放入[共用无线配置](../common-files)。遇到已有目录或同名文件冲突时停止。配置、下载和编译后核对 Git 差异。
- 先生成救援镜像，保留上游有线管理和恢复工具。随后只在正式镜像中加入[原生服务和首启配置](../files)、已验证的特制 sing-box 和离线面板。两种镜像都排除 Prism、专用在线更新器、发行版 sing-box 和 Mihomo。
- 构建时分别从两种镜像提取无线脚本和 ARM 工具，使用 [QEMU 场景测试](../tests/wireless.sh)检查首次探测、热插拔、配置保留和迟发现。实机验收还要检查冷启动期间的广播。
- 解包检查 fwtool 支持机型、FIT、板级设备树、SquashFS、救援清单、ELF 一致性和微码。FIT 分区限 16 MiB。217 MiB 共享 UBI 区的 184 MiB 根文件系统上限为本仓保守策略，余量包含可写层、坏块和 UBI 开销，实际上限仍取决于设备状态。
- 独立运行 verify 复核交接，不替代镜像或 ELF 实测。工作流额外对比生成任务传出的清单摘要，写令牌只交给草稿步骤。
- 构建较长，先确认磁盘和内存。若托管运行器容量或时限不足，检查日志后调整构建资源，不能将失败运行的残留文件手动补入已验收目录。

## 验收与发布

1. 从成功的 Build 下载 `firmware-<Run ID>` 或 `core-<Run ID>`。另下载 `build-record`（完整最新版本）或 `manual-record`（其他模式）。记录含源码提交、有效版本清单的 Base64 字段 `lock`、产物及草稿身份和文件摘要。同一个项目提交可以对应不同上游版本。
2. 核对记录中的 `files.SHA256SUMS.sha256`，在附件目录执行 `sha256sum -c SHA256SUMS`。备份配置和可回退固件，按[实机记录](operations.md#实机记录)验收。保留 Run ID、摘要和实机结论。
3. 在 `main` 运行 [Publish](../.github/workflows/publish.yml)，输入原 Build Run ID。首次保留两个复选框为空，仅核验。确认实机验收并获准发布后，新建运行，勾选 `accepted` 和 `publish`。公开原草稿，不编译或替换附件。仅完整固件设置为 Latest。
4. 构建提交必须仍为主分支顶端。缺少或过期的记录、旧工作流产物和被替换的附件不能发布。需要时重新构建并验收。若发布请求超时，先核对远端草稿、标签和附件，勿直接重试。设备异常时保留现有正式版，按备份方案回退。

### 标题与上游更新

草稿用生成当天的北京时间，正式发布时按发布当天的北京时间重新生成标题。完整固件取 `build-info.json` 的 ZWRT 修订号，独立程序标明目标平台。标题示例如下。

- `ZWRT G7615AV5 · r39429 · sing-box v1.14.13 ZXSEC · 2027.01.02`
- `sing-box v1.14.13 ZXSEC · Linux ARM64 · 2027.01.02`

[发布说明脚本](../ci/release-notes.cjs)按原 Build 的 Run ID 查找上一个同类正式版。完整固件只写 ZWRT 和 sing-box 的变化，独立程序只写 sing-box。首版引用 ZWRT 基线提交或 sing-box 官方发布说明。后续版本按实际提交对比，版本未变时只标明当前版本。

### 自动生成中文摘要

构建产物通过检查后，[Build](../.github/workflows/build.yml) 的 `summaries` 作业读取上次同类正式发布的构建清单。完整固件将有变化的 ZWRT 和 sing-box 合并到一次 Copilot 请求中，独立程序仅处理 sing-box。组件未变时跳过该组件，均未变时不下载 CLI 或调用模型。

[摘要脚本](../ci/copilot-summary.cjs)从 [GitHub 比较接口](https://docs.github.com/en/rest/commits/commits#compare-two-commits)单次返回的最多 250 条提交中排除合并提交，优先选择 G7615AV5、ZX279133 和相关驱动，过滤明显属于其他机型的标题。每个组件最多选取 120 条记录，生成最多 8 条中文要点。脚本检查引用编号、部分数字和机型限制，并用对应的上游提交或官方发布页生成链接。发布前请在核验预览中对照来源，特别注意适用机型、数据方向和生效条件。

额度耗尽、下载或生成失败、组件没有合格的摘要时，草稿保留相应上游的原始提交标题或官方说明。读取失败时只保留版本和来源链接。草稿将实际采用的内容和对比起止提交保存到 `build-record.json`，不增加 Release 附件。[Publish](../.github/workflows/publish.yml) 核验和正式发布都不再调用模型。若上一正式版改变导致对比范围不匹配，受影响的组件改用新范围的原始记录。上一版列出了构建清单却无法核验时仍停止发布。

通常将 `zwrt_summary` 和 `sing_box_summary` 留空即可沿用构建摘要。如需修订，可分别填写有变化的组件。核验时填写的修订不会保存，正式发布时需再次填写。直接编辑草稿正文的内容会在续传或发布时被覆盖。

### 仅使用 Copilot 免费额度

摘要任务限定在本个人公开仓库的 `main`。它通过 [Actions 内置令牌](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/copilot-cli-in-github-actions)使用仓库所有者的 Copilot Free 额度，只授予读取仓库和请求 Copilot 的权限。CLI 使用自动选模，不配置付费备用服务。用量可在该作业的运行摘要中查看。

**费用限制由 GitHub 账号执行。** 保持 [AI usage](https://github.com/settings/billing/ai_usage) 的 Additional usage 关闭，并在 [Budgets and alerts](https://github.com/settings/billing/budgets) 保持 All AI Credit SKUs 为 0 美元且超额停止。内置令牌无法核实个人计费设置，CLI 的单次软限制也不能拦截付费。变更套餐或开启额外付费前，先将仓库 Actions 变量 `DISABLE_COPILOT_SUMMARIES` 设为 `true`，等已启动的摘要作业结束。关闭后仍可生成原文草稿、核验和发布。

## 下载、编译和缓存

打开 `firmware` 的 Summary，按阶段名查找同名日志组。运行期间可直接打开构建步骤查看当前阶段。救援镜像用 `rescue` 标记，正式镜像用 `sysupgrade` 标记。

本仓仅在公开仓库的 GitHub 临时托管 Linux 运行器、从主分支手动或定时发起的完整固件任务中按需清理工具链。恢复缓存前若可用空间不足 40 GiB，依次检查 Android SDK、.NET、GHC、GHCup、Swift。仅考虑 [runner.cjs](../ci/runner.cjs) 列出的绝对路径，跳过符号链接和挂载点，每项之后重新测量，达到目标立即停止。恢复缓存后不足 28 GiB 会提前退出。

完整固件编译时每 10 秒采样一次，低于 5 GiB 告警，低于 2 GiB 请求停止本次编译进程组，给诊断日志预留空间。Summary 记录阶段时间、工作目录大小、剩余磁盘、内存和交换区用量。这里的容量是初始保护阈值，峰值是采样结果。快速写入可能在两次采样之间耗尽磁盘。

- **下载停滞。** 下载监管依赖 util-linux 的 `setpriv --pdeathsig`，用于在监管脚本异常退出时停止同组下载进程。每次 `make download` 最多运行 15 分钟。超时或确认临时网络故障后，先清理下载进程，再降低并行度重试一次。检查首次错误与重试诊断。并行输出的最后一个包名不能单独证明该包阻塞。
- **编译失败。** 记录首次错误、阶段和并行度。`make world` 失败后不会切换单线程重编。并行数按可用 CPU 计算，并按每个任务至少 1 GiB 可用内存估算上限。该估算不保证峰值内存足够。
- **下载复用。** 救援和正式镜像共用本轮 ZWRT 源码树的 `dl/`。由上游下载规则校验归档。通过 GNU Make 的标准输入只给顶层 `download` 目标设置失败即退出，避免前序子任务失败被后续成功掩盖。不同构建之间不恢复或保存源码归档。
- **编译缓存。** `tmp/ccache` 上限 4 GiB。CI 按系统、架构、版本锁、配置和主机依赖脚本隔离缓存。启用缓存的主线构建未精确命中时，待固件复核成功后保存。检查 Summary 中的恢复键和 ccache 命中率。恢复缓存不代表所有编译任务都会命中。

## 版本适配记录

固件内置程序与独立程序使用相同的 [sing-box 补丁](../patches/sing-box)。两者都保留 ZXSEC、kTLS 和软件回退，不再向 NNP 驱动提交直连地址。ZWRT 负责卸载符合条件的转发连接。

[机型配置](../configs/g7615av5.config)在 `# @sysupgrade` 后选用 `kmod-nft-queue`，由 [ZWRT 包依赖](https://github.com/fxfall/ZWRT/blob/f22099acd62d6c5f49d6ad6ffd9b17e37de28762/package/kernel/linux/modules/netfilter.mk#L1420-L1427)带入 `kmod-nfnetlink-queue`。构建器解包正式镜像后，检查同一内核版本目录下是否同时存在 `nft_queue.ko` 和 `nfnetlink_queue.ko`，缺少任一模块即报错。

仅替换独立程序不会补齐系统模块。发布前在设备上分别[核验 NFQUEUE 预匹配](operations.md#检查-nfqueue-预匹配)和[硬件转发](operations.md#核实-nnp-硬件转发)。

若 WSL 允许创建无特权用户和网络命名空间，可对相同补丁源码构建的 Linux 本机程序执行 `unshare -Urn bash tests/namespace.sh /path/to/native-sing-box`。只在隔离空间使用合成网卡，不对宿主网络执行该测试。
