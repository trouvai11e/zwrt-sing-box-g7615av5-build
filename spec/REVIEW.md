# zwrt-build 命令行样例审查

以下每行对应 spec/cases/ 中一个 TOML 文件。命令列省略 zwrt-build。除 08 外，stdin 均为零字节。预期列均以 LF 结尾，另一输出流为空。用法字样逐字代表下方整行。

```text
usage: zwrt-build build sing-box | build full [--core-from DIR] | verify <sing-box|full> DIR
```

| 样例 | 参数 | 沙箱输入或变化 | 预期输出 | 退出码 |
| --- | --- | --- | --- | ---: |
| 01-help | `--help` | 空目录，显示用法 | stdout `用法` | 0 |
| 02-empty | 无 | 无参数，标准输入为空 | stderr `用法` | 2 |
| 03-mode | `build all` | 未知模式 | stderr `用法` | 2 |
| 04-board | `build full --device zte_g7615av5_nowifi` | 禁止替换机型 | stderr `用法` | 2 |
| 05-skip | `build full --skip-verify` | 禁止跳过验收 | stderr `用法` | 2 |
| 06-core-flag | `build sing-box --core-from out` | 仅完整模式能复用内核 | stderr `用法` | 2 |
| 07-no-dir | `verify full` | 缺少目录 | stderr `用法` | 2 |
| 08-stdin | `build sing-box` | 空目录，标准输入为 build full 加换行，忽略它 | stderr `error: missing versions.toml` | 1 |
| 09-missing | `build full` | 无版本清单 | stderr `error: missing versions.toml` | 1 |
| 10-bad-toml | `build full` | 清单含未闭合的表头 | stderr `error: invalid versions.toml` | 1 |
| 11-unpinned | `build sing-box` | 内核提交号写成 main | stderr `error: invalid sing_box.commit` | 1 |
| 12-handoff | `build full --core-from absent` | 指定交接目录不存在，不能回退重编 | stderr `error: missing core directory` | 1 |
| 13-core | `verify sing-box out` | 独立包的完整模拟交接目录 | stdout `verified sing-box out/SHA256SUMS` | 0 |
| 14-full | `verify full out` | 完整模式的模拟交接目录 | stdout `verified full out/SHA256SUMS` | 0 |
| 15-unicode | `verify full 固件包` | 完整模式，中文目录 | stdout `verified full 固件包/SHA256SUMS` | 0 |
| 16-mode-mismatch | `verify full out` | 拿独立模式清单验完整模式 | stderr `error: mode mismatch` | 1 |
| 17-commit | `verify sing-box out` | 构建提交号与期望不符 | stderr `error: commit mismatch` | 1 |
| 18-wrong-board | `verify full out` | 清单指向 nowifi | stderr `error: target mismatch` | 1 |
| 19-no-rescue | `verify full out` | 缺救援镜像 | stderr `error: missing initramfs.itb` | 1 |
| 20-empty-image | `verify full out` | 正式镜像为零字节 | stderr `error: empty sysupgrade.bin` | 1 |
| 21-hash | `verify sing-box out` | 生成校验清单后篡改独立包 | stderr `error: checksum mismatch: sing-box-linux-arm64-zxsec.gz` | 1 |
| 22-extra | `verify full out` | 多出上一次构建的文件 | stderr `error: unexpected file: old.bin` | 1 |
| 23-checksums | `verify sing-box out` | 重复的校验条目 | stderr `error: invalid SHA256SUMS` | 1 |
| 24-path | `verify sing-box out` | 清单含 ../ 前缀的越界路径 | stderr `error: invalid SHA256SUMS` | 1 |
| 25-oversize | `build full --jobs 18446744073709551616` | 不支持的参数附超大整数 | stderr `用法` | 2 |
| 26-no-config | `verify full out` | 没有配置附件 | stderr `error: missing config.buildinfo` | 1 |

## 输入约定

- 01 至 09 和 25 的工作目录为空。10 的 versions.toml 只有 `[broken` 和 LF。11 使用 12 的固定版本清单，将 sing_box.commit 变为 main。12 提供有效清单但无 absent 目录。
- 13 至 24 和 26 的 GITHUB_SHA 是 40 个字符 1。17 的清单提交为 40 个字符 2。18 的机型为 zte_g7615av5_nowifi。其余使用 zte_g7615av5。模拟附件内容为单行 mock-core、mock-upgrade、mock-rescue 和 mock-config，均带 LF。20 的空文件校验值与内容一致，确保空文件检查独立生效。
- 目录名为样例编号和名称加 .in。测试数据使用合成字节，未导入真实固件或代理配置。13 至 15 仅验证交接。缺少真实构建验收时一律不允许发布。
- 详见 [行为规范](SPEC.md) 与 [需要实编的验收项](ACCEPTANCE.md)。批准后，任何已批准输入或预期的变动都应重新审查。
