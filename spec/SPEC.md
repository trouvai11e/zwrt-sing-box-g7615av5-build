# zwrt-build 行为规范

本程序在 Linux 构建主机上管理中兴 ZXHN G7615AV5 的定制 sing-box 和 ZWRT 固件。WSL 与 GitHub Actions 共用同一程序。阅读 [逐例审查表](REVIEW.md) 和 [真实构建验收](ACCEPTANCE.md)。

## 输入

在构建仓库根目录运行。命令区分大小写，只接受以下形式。无论标准输入中有什么都不解析，不交互询问，也不读个人代理配置。

```text
zwrt-build --help
zwrt-build build sing-box
zwrt-build build full
zwrt-build build full --core-from DIR
zwrt-build verify sing-box DIR
zwrt-build verify full DIR
```

- 先检查命令和参数数量。路径按单个参数传递，支持空格、中文和绝对路径。仅允许给 full 指定一次 --core-from。
- build 先从 versions.toml 读取固定的 GitHub 来源、40 位小写十六进制提交号、工具链版本和 SHA-256。拒绝浮动分支及无效输入。指定复用时随后检查交接目录，再检查实际构建依赖。不得静默回退。
- 内核模式只获取所需的源码、补丁和工具，生成 Linux ARM64 静态内核并验证。完整模式另读 configs/g7615av5.config、common-files/ 和 files/，取固定的 ZWRT、四个 feeds 及官方 Dashboard。不得改写已跟踪的 ZWRT 源码或覆盖上游脚本。锁定目标 zte/zx279133/zte_g7615av5。
- 完整模式默认构建一次内核。有 --core-from 时，先对独立包执行交接复核，再验证真实 ELF、压缩内容、提交、工具链与上游版本。失败即停止。禁止通过外部输入指定其他板型、移动分支、关闭验收或发布。
- verify 只读指定的附件目录，独立于工作目录的 versions.toml。期望提交来自 Actions 的 GITHUB_SHA 或本地 git rev-parse HEAD。两者都可用时须一致。缺少可信提交号或格式错误即失败。不得取附件自报的提交号作为期望值。

## 输出

构建中间文件放在 tmp/ 下每次独立的目录，Cargo 使用 target/。成功后将本次验收过的附件放入 dist/ 下独立目录。标准输出只写一行相对清单路径，结尾 LF。诊断、子进程日志与输出分开，禁止写出令牌、节点或完整环境变量。失败保留脱敏日志和上次成功结果，不复用旧清单，不输出成功路径。

| 模式 | 可交接的附件 |
| --- | --- |
| sing-box | sing-box-linux-arm64-zxsec.gz、build-info.json、SHA256SUMS |
| full | 上述三项加 sysupgrade.bin、initramfs.itb、config.buildinfo |

正式镜像与独立包使用同一份已验证 ELF。完整模式必须验证正式和救援镜像。原产物名称和构建参数写入元数据，附件统一使用表中名称。

## 交接复核

verify 在无发布凭据的环境内核对附件传输完整性。先检查目录、清单和元数据文件，再依次核对元数据、必需文件、额外文件、校验清单格式及内容摘要。只允许非空普通文件，不跟随符号链接，拒绝子目录和未列出的附件。任何异常都停止，目录不修改。

- build-info.json 的最小字段为 schema（整数 1）、mode、target（固定 zte_g7615av5）、commit（构建仓完整提交号）。真实 build 还要记录上游锁定版本、工具链、检查结果和原始 ELF 摘要。实际发布任务必须使用本次只读构建任务生成、已验收且来源匹配的产物。
- SHA256SUMS 按文件名字节升序，每行由 64 位小写十六进制 SHA-256、两个空格、一个白名单文件名和 LF 组成。排除清单本身，其余文件各出现一次。禁止绝对路径、路径分隔符和重复条目，解析后仅按固定白名单访问。
- 复核成功输出一行 `verified <模式> <DIR>/SHA256SUMS`。所有离线复核样例均为人工短文本。它们只验证清单、提交与字节传输。发布还要求实际编译和镜像验收通过且附件摘要与受信构建任务的记录一致。单独运行 verify 无权发布。

## 退出状态与错误

| 退出码 | 语义 |
| --- | --- |
| 0 | --help、构建或交接复核成功 |
| 1 | 缺少清单、输入解析失败、依赖或构建阶段失败、产物复核失败 |
| 2 | 命令、模式、参数组合或数量错误 |

帮助信息和错误用法共用以下单行，帮助走 stdout，用法错误走 stderr。失败时 stdout 为空。样例中的错误提示严格匹配，LF 结尾。构建阶段错误需指出阶段与失败原因。

```text
usage: zwrt-build build sing-box | build full [--core-from DIR] | verify <sing-box|full> DIR
```

每次外部调用分别检查进程能否启动、是否成功退出、预期输出是否存在且有效。任何检查失败都不得继续依赖该结果的阶段。日志与归档均不得包含私人数据。

## 范围外

本地命令不推送、不发布、不刷机。定时任务检查 ZWRT 与 sing-box，任一更新就按同一份锁定清单完整构建并生成草稿。手动构建可选上游最新版本或仓库基线。`Publish` 默认仅核验，须确认实机验收和发布后才能公开原草稿。不上载个人配置，不修改 sing-box-json-rewrite，不重写 Go 内核和 ZWRT Makefile，不在路由器安装 Rust。真实网络与硬件加速另行实机验证。

## Open questions

- [x] 构建管理语言已选 Rust。保留上游 Go 和 Make 编译体系。
- [x] 支持模式为 sing-box 与 full。完整构建同时保留独立内核和救援镜像。
- [x] 本地在 WSL 开发、测试和试编，验收后由 Windows Git 与 gh 推送审查。
- [x] CLI 细节按已审查计划编写为候选样例，具体预期由维护者在终端逐例或整体批准。

