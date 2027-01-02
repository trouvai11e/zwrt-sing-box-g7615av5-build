# 构建与验收

## 固定输入

[versions.toml](../versions.toml) 固定 [SagerNet/sing-box](https://github.com/SagerNet/sing-box)、[fxfall/ZWRT](https://github.com/fxfall/ZWRT)、[SagerNet/sing-box-dashboard](https://github.com/SagerNet/sing-box-dashboard) 的完整提交号，以及 Linux amd64 Go、Zig 版本和摘要。四个 feeds 由锁定的 ZWRT 提交提供，获取后逐一检查 HEAD。Go 模块由 go.sum 校验。工具链归档、Rust crates、Ubuntu 软件包、OpenWrt 的下载镜像仍从各自的来源取得。构建需要联网。

## 版本检查

在项目根目录用 Node.js 18.15.0 或更新版本（[运行器使用 `fs.statfsSync`](https://nodejs.org/download/release/v18.20.8/docs/api/fs.html#fsstatfssyncpath-options)）、Git 和已认证的 GitHub CLI 运行只读查询。

```bash
node ci/upstream.cjs discover
```

命令从 SagerNet 的最新正式 Release 读取 `vX.Y.Z`，排除草稿和预发布版，再解析轻量标签或附注标签对应的提交。同时从 fxfall/ZWRT 的远端 HEAD 读取默认分支和提交。成功时输出 `sing_box.version`、`sing_box.commit`、`zwrt.branch` 和 `zwrt.commit`。任一查询失败会退出，不输出部分结果，不写入仓库。

分开审查两个上游的变更。升级 sing-box 时同步更新清单中不带 `v` 的 `version` 和完整 `commit`。升级 ZWRT 时只更新对应的 `commit`。构建始终读取清单，最新版本查询不会改变构建输入。构建器在下载工具链前用 Node.js 和 Git 核对官方标签与锁定 SHA，网络失败或不一致时停止。单独联网复核锁定标签无需编译 sing-box 或固件。

```bash
cargo test --locked --bin zwrt-build tests::locked_sing_box_tag -- --exact --ignored
```

### 自动升级 PR

[Check upstream versions](../.github/workflows/updates.yml) 每天 UTC 02:27（北京时间 10:27）分别查询两个上游。手动运行请选择 `main`，选择 `both`、`sing-box` 或 `zwrt`。默认只预览，Summary 列出锁定值、新提交、比较链接和建议分支。手动勾选 `create` 只影响当次运行。

1. 先预览并核对上游。仓库 Actions 通用设置保留默认只读权限，创建 PR 需开启 **Allow GitHub Actions to create and approve pull requests**。该设置同时允许工作流批准 PR，本项目脚本只创建 PR，不提交评审。
2. 要定时自动创建 PR，将仓库 Actions 变量 `UPSTREAM_AUTO_PR` 设为 `true`。未设置或设为 `false` 时定时任务只预览。停用时先关闭该变量，再按需恢复仓库权限。已经开始的任务不会随变量变化自动停止。
3. 每个上游独立运行。sing-box 只接受版本号上升的正式版，跳过较旧的维护版，拒绝同标签改指。ZWRT 只接受 GitHub 比较结果为 `ahead` 的默认分支提交。新分支名含目标和基准提交前 12 位，写入前复核 `main` 和最新上游目标，ZWRT 还会重新检查提交关系。只有首次运行可以创建 PR。要重新尝试，请新建一次运行。不改写已有分支，不合并或关闭已有 PR。
4. 建分支前复查同类 PR，发现冲突就跳过。若建分支后 `main` 前移或出现同类 PR，停止创建并保留分支。其他维护者仍可在提交不变时把该分支关联到 PR。即使两个 PR 同时通过验证，也要依次处理。先合并和发布一项，再处理另一项。若基准过期，保留原验收资料，经审核关闭过期 PR 后重新发现和验证。相同基准与目标的 PR 被关闭后不会自动重开。建分支后意外中断时，只有父提交和源码树都匹配才会续建 PR。
5. 创建后由独立只读任务对该提交运行 `Project Validation`，结果见发现任务。候选构建另行核对该分支和提交最近一次已完成的 `pull_request` 验证，并检查对应运行尝试中的作业。仓库内置令牌创建的 PR 需要有写权限的维护者在 PR 页面选择 **Approve workflows to run**。先检查提交和版本差异，参见 [GitHub 的触发规则](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow#triggering-a-workflow-from-a-workflow)。批准检查不会批准合并或启动产品构建。

查询和验证只读，只有创建任务请求 `contents: write` 和 `pull-requests: write`。不需要个人令牌或 `actions: write`。基础验证不会试编产品或验证设备驱动，实际试编、合并和发布分别确认。

### 主线构建草稿续传

如果 `main` 上的 [G7615AV5](../.github/workflows/build.yml) 已完成编译，但草稿上传中断，请在原运行中选择 **Re-run failed jobs**。续传只支持复用原构建产物。脚本会清理同名的 `starter` 残留并重新上传，已完成的附件必须与原文件大小和摘要一致。

不要选择 **Re-run all jobs**。重新编译的镜像摘要可能变化，续传会拒绝覆盖已有附件。需要重新编译时，请用 **Run workflow** 新建一次运行。

### 版本与构建信息

程序版本为 `X.Y.Z-zxsec-<本仓提交前12位>`。构建信息中 `versions.sing_box.commit` 指向上游源码，`commit` 指向本仓构建提交。Dashboard 和发布说明都核对完整程序版本。复用内核时请提供同次构建的附件，旧清单缺少版本字段会被拒绝。

每次升级都要重验补丁、标签、版本字符串、工具链、机型与驱动。Rust 工具链、Cargo.lock、CI Action 提交和行为规范工具的摘要也要一起复核。不要为使检查通过而改写已批准样例。

完整构建对 ZWRT 多取一次提交历史，用 `--filter=blob:none` 保留历史目录树，省去历史文件内容。临时跟踪分支仅指向锁定 SHA，供上游 `scripts/getver.sh` 计算修订次数。获取源码后会禁用 Git 传输并在 `package/base-files` 运行一次 `git rev-list --count HEAD .`，确认上游计算包版本时无需临时联网拉取目录树。构建拒绝 `r0`、提交不匹配或镜像 `/etc/openwrt_release` 中修订号与描述不一致的产物。可在仓库根目录单独联网核对修订号。

```bash
cargo test --locked locked_zwrt_history -- --ignored --nocapture
```

## 可重现的检查

在干净检出中运行与 PR 相同的工具和脚本检查。规范检查脚本支持 Linux x86_64 和 ARM64，通过 HTTPS 下载工具并核对固定的 SHA-512 摘要。

```bash
bash ci/validate.sh
```

除 Rust 检查与规范样例外，`ci/validate.sh` 还会运行下列测试。

- ShellCheck 检查 `ci/` 和 `tests/` 中的 Shell 脚本，`test-check-zxsec.sh` 离线核对设备探测和计数器变化。
- `upstream.cjs`、`updates.cjs` 和 `runner.cjs` 验证上游版本解析、升级 PR 和构建进程监管。
- `test-smoke-zxsec.sh` 用 QEMU 替身检查完整版本。`defaults.sh` 模拟 UCI 与 procd，检查启动条件。
- `draft.sh` 借助临时 Git 历史和模拟 GitHub API 测试草稿续传与发布说明，并通过 `candidate.cjs` 和 `promotion.cjs` 检查候选交接和发布。
- `ci-build.sh` 用模拟构建器检查两种模式的清单交接、旧目录干扰和内核不一致。

这些测试不访问实际设备或发布接口。若已有大量构建缓存，可以用 git checkout-index 把暂存内容导出到新的干净目录再做规范检查。通过这些测试不能替代固件解包、上机或真实云端测试。

- 独立构建会检查自定义 Go 模块、静态 ARM64 ELF、完整标签、Cronet、版本、QEMU 配置、环回 HTTP 代理及诊断鉴权。完整构建再测官方静态文件与原生 API。
- 先按目标板生成并验收无定制服务的救援环境，再叠加正式服务和 Prism 补丁构建升级包。两轮共用本次运行的源码树。工作流只使用构建器成功返回的清单路径。
- 解包检查 fwtool 支持机型、FIT、板级设备树、SquashFS、救援清单、ELF 一致性和微码。FIT 分区限 16 MiB。217 MiB 共享 UBI 区的 184 MiB 根文件系统上限为本仓保守策略，余量包含可写层、坏块和 UBI 开销，实际上限仍取决于设备状态。
- 独立运行 verify 复核交接，不替代镜像或 ELF 实测。工作流额外对比生成任务传出的清单摘要，写令牌只交给草稿步骤。
- 构建较长，先确认磁盘和内存。若托管运行器容量或时限不足，检查日志后调整构建资源，不能将失败运行的残留文件手动补入已验收目录。

## 候选验收与回退

1. 从最新 `main` 创建同仓库的 `upgrade/sing-box-*` 或 `upgrade/zwrt-*` 分支。每个 PR 只修改 `versions.toml`。sing-box 同时变更版本和提交，ZWRT 只变更提交。补丁或脚本调整需先单独审查合并。等待对应提交通过 `Project Validation`。
2. 确认需要试编后，在 Actions 的 `Build Candidate` 选择 `main`，填写数字 PR 编号。ZWRT 必须选择 `full`，sing-box 可先选 `sing-box`。取消勾选 `cache` 可跳过 ZWRT 下载和编译缓存恢复。候选任务不保存这两种缓存。
3. 在 Summary 核对基准、候选提交、源码树、上游版本和补丁摘要。编译和复核通过后，下载 `firmware-<Run ID>` 或 `core-<Run ID>`，以及 `validation-<Run ID>-1` 中单独保存的 `validation-report.json`。草稿与对应 Artifact 使用同一组文件。报告包含提交、验证运行、产物和草稿 ID、附件 ID、工具链、清单与文件摘要。报告保留生成时的 `pending` 状态，验收结果另行记录。
4. 对照报告核对运行号和 `SHA256SUMS` 的 SHA-256，再在附件目录执行 `sha256sum -c SHA256SUMS`。确认机型、回退固件和配置备份后，按[实机记录](operations.md#实机记录)验收。候选不得直接发布。若设备异常，保留既有正式版和诊断资料，停止合并。

候选和正式入口共用只读的 [compile.yml](../.github/workflows/compile.yml)。候选固定检出已检查的提交，草稿任务在独立运行器使用主分支代码复核。构建时 PR 关闭、提交变化、主分支前移或验证结果变化都会使原记录失效。若变化发生在上传期间，可能留下草稿，未成功完成且没有对应报告的运行不能用于验收。重新发起 `Run workflow` 获取新的运行号，候选不复用旧运行号重跑。

### 原样发布候选

1. 将实机记录与候选 Run ID、清单摘要和回退版本一同保存。验收通过并得到合并批准后，升级 PR 使用 **Create a merge commit**。确认第一父提交是原基准，第二父提交是候选，合并后的源码树与候选完全相同。这里不适用工具开发 PR 的 Squash 合并方式。
2. 在合并提交仍为 `main` 顶端时，从 `main` 手动运行 [Publish Candidate](../.github/workflows/promote.yml)。填写原 **Build Candidate** 的 Run ID，首次保留两个复选框为空。核对 Summary 中的 PR、标签、Release ID、提交和清单摘要。此时只核验，读取私有草稿也需要具备写入权限。
3. 得到本次正式发布批准后，使用相同 Run ID **新建**一次运行，同时勾选 `accepted` 和 `publish`。前者是操作者对实机验收的确认，工作流不能自动判断设备是否正常。后者授权公开原草稿。不要用 Re-run，也不要直接点击草稿页的发布按钮。
4. 发布前重新核对两份 Artifact、版本、验证运行、合并关系、原草稿和附件。新版验收报告必须为 schema 2。只更新原 Release 的说明和发布状态，标签指向实际构建的候选提交，不重新编译或上传。独立内核不设置为 Latest。发布后复核附件及标签指向。

主分支前移、报告过期、重跑验证、附件被替换、已有同名标签或同类更新版本已发布时，停止操作并保留旧正式版。不要修改报告绕过检查。发布过程中不要并行修改主分支、草稿或标签。若发布请求超时或发布后核验失败，先核对远端 Release ID、标签与附件，公开操作可能已经生效。不要自动重试或移动标签。设备异常时按已备份配置和上一份已核验固件恢复，代码回退走单独的回退 PR。

## 下载、编译和缓存

打开 `firmware` 的 Summary，按阶段名查找同名日志组。运行期间可直接打开构建步骤查看当前阶段。救援镜像用 `rescue` 标记，正式镜像用 `sysupgrade` 标记。

本仓仅在公开仓库的 GitHub 临时托管 Linux 运行器、从主分支手动发起的完整固件任务中按需清理工具链。恢复缓存前若可用空间不足 40 GiB，依次检查 Android SDK、.NET、GHC、GHCup、Swift。仅考虑 [runner.cjs](../ci/runner.cjs) 列出的绝对路径，跳过符号链接和挂载点，每项之后重新测量，达到目标立即停止。恢复缓存后不足 28 GiB 会提前退出。

完整固件编译时每 10 秒采样一次，低于 5 GiB 告警，低于 2 GiB 请求停止本次编译进程组，给诊断日志预留空间。Summary 记录阶段时间、工作目录大小、剩余磁盘、内存和交换区用量。这里的容量是初始保护阈值，峰值是采样结果。快速写入可能在两次采样之间耗尽磁盘。

- **下载停滞。** 下载监管依赖 util-linux 的 `setpriv --pdeathsig`，用于在监管脚本异常退出时停止同组下载进程。每次 `make download` 最多运行 15 分钟。超时或确认临时网络故障后，先清理下载进程，再降低并行度重试一次。检查首次错误与重试诊断。并行输出的最后一个包名不能单独证明该包阻塞。
- **编译失败。** 记录首次错误、阶段和并行度。`make world` 失败后不会切换单线程重编。并行数按可用 CPU 计算，并按每个任务至少 1 GiB 可用内存估算上限。该估算不保证峰值内存足够。
- **源码复用。** CI 优先恢复同架构、版本和配置的归档，找不到时回退到同架构的已验证归档。工作目录为 `tmp/dl`。下载时临时应用 [Make 补丁](../ci/download.patch)，让前序子任务的失败向上传递，并记录 Make 展开后的文件名与预期摘要。编译前撤销补丁。更新 ZWRT 版本时需重新核对这两处上游规则。
- **源码保存。** 缓存键由架构、版本清单、配置、ZWRT 补丁与 `ci/download.patch` 决定。候选构建、禁用缓存或精确命中时跳过暂存和保存。只有能核对 SHA-256 的普通文件才进入 `tmp/verified-dl`。复制后再次校验。若当前轮下载成功、随后编译失败，已验证的归档可保存到带 `-partial` 后缀的键，供后续构建补齐。下载中断、校验失败或取消时不保存。Runner 被强制终止时不能保证保存步骤执行。
- **编译缓存。** `tmp/ccache` 上限 4 GiB。CI 按系统、架构、版本锁、配置、ZWRT 补丁和主机依赖脚本隔离缓存。启用缓存的主线构建未精确命中时，待固件复核成功后保存。检查 Summary 中的恢复键和 ccache 命中率。恢复缓存不代表所有编译任务都会命中。

## 版本适配记录

定制补丁基准为本地 sing-box-zxsec 提交 `aa21fc8118f372ceb6d30913a9d9e2fd9420ad86`。在 ZWRT 中使用 /dev/nnp。该驱动在 nnp_ctl_cdev.c 将原有 N 系列 ioctl 归一化至 V 系列。原生模式设置 SINGBOX_NO_PRISM_NFT，避免写入未由 Prism 创建的动态集合。原有硬件功能仍需实机验收。

若 WSL 允许创建无特权用户和网络命名空间，可对相同补丁源码构建的 Linux 本机程序执行 `unshare -Urn bash tests/namespace.sh /path/to/native-sing-box`。只在隔离空间使用合成网卡，不对宿主网络执行该测试。
