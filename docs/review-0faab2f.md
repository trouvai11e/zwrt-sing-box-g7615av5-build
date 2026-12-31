# G7615AV5 构建与运行代码审查

本次审查核对 [`0faab2f`](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/commit/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c) 的构建、交接、升级和运行路径。建议下次发布前先处理三项高优先级问题，分别涉及用户确认的固件版本、不同客户端的分流策略和 SEC 驱动报错时的进程稳定性。

## 高优先级

### H1 在线升级可能安装用户未确认的版本

`bug` · [patches/zwrt/0002-fwupdate.patch 第 309 至 344 行及第 381 至 384 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/zwrt/0002-fwupdate.patch#L309-L384)

LuCI 用页面加载时的版本生成确认框。点击后，下载请求不带版本，升级请求只带是否保留配置。后台定时检查或另一管理页面可以覆盖共享的 `check.json`。`confirmed_image()` 拿最新缓存和在线结果比较，两者一致就能通过，即使弹窗显示的是上一个版本。[锁定的 RPC 接口](https://github.com/fxfall/ZWRT/blob/c30d78536dc16669bb247e85bb5248e023d63c21/package/utils/luci-app-fwupdate/root/usr/libexec/rpcd/luci.fwupdate#L27-L56) · [确认框和下载调用](https://github.com/fxfall/ZWRT/blob/c30d78536dc16669bb247e85bb5248e023d63c21/package/utils/luci-app-fwupdate/htdocs/luci-static/resources/view/system/fwupdate.js#L110-L180)

用仓库的合成发布数据复现。当前版本为 98，页面读到 100。模拟后台检查将候选换为 101，同时更换镜像内容和摘要。接着执行 `download` 和 `verify`，结果为 `verified=101`。测试止于模拟的 `sysupgrade --test`。

建议把确认时的标签、大小和摘要带入下载和升级请求，并与下载记录、在线结果及本地文件核对。用两个会话回归。候选变化时应要求重新确认。

### H2 Prism 可能把单个客户端的直连规则应用到其他客户端

`bug` · [patches/sing-box/0001-zxsec.patch 第 2966 至 3005 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L2966-L3005) · [第 4269 至 4279 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L4269-L4279)

直连跟踪器用规则的显示文本判断规则是否只依赖目的地址。用锁定版本的 `NewRuleSetItem` 构造同名规则集，分别关闭、打开来源地址匹配，得到如下分类。

```text
matchSource=false description=rule_set=lan-clients destinationScoped=true
matchSource=true  description=rule_set=lan-clients destinationScoped=true
```

匹配时确实读取了来源标志，`String()` 只输出标签。现有测试手写了带标志的字符串。Prism 开启动态直连、使用非全局模式且未采用 WAN 白名单时，客户端 A 命中按来源限定的直连规则后，若公网目的 IP 成功写入动态集合，客户端 B 访问同一地址也可能提前直连。原生服务关闭了这条 nftables 写入路径。[上游规则实现](https://github.com/SagerNet/sing-box/blob/68c269c0f816ab3740a29f8531ba544e56694506/route/rule/rule_item_rule_set.go#L122-L190) · [现有测试](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L3607) · [Prism 目的地址判断](https://github.com/fxfall/ZWRT/blob/c30d78536dc16669bb247e85bb5248e023d63c21/package/fxfall/luci-app-prism/root/usr/libexec/prism/prism-ctl#L3331-L3334)

建议从结构化规则判断适用范围。无法确认仅依赖目的地址时跳过全局缓存。回归时让两个来源访问相同 IP，分别核对各自出口。

### H3 单条设备请求持续返回 EINVAL 时会无限递归

`bug` · [patches/sing-box/0001-zxsec.patch 第 12023 至 12087 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L12023-L12087)

`SubmitOne` 收到 `EINVAL` 后调用单元素 `SubmitBatch`。只有 `ENOTTY` 会设置 `noSubmitOne`，所以批量函数又把原请求交还给 `SubmitOne`。持续收到同一错误时调用栈会一直增长，最终可能使 sing-box 退出。[锁定驱动的参数检查](https://github.com/fxfall/ZWRT/blob/c30d78536dc16669bb247e85bb5248e023d63c21/target/linux/zte/patches-7.3/257-crypto-zx279133-ipsec.patch#L4544-L4552) · [错误返回路径](https://github.com/fxfall/ZWRT/blob/c30d78536dc16669bb247e85bb5248e023d63c21/target/linux/zte/patches-7.3/257-crypto-zx279133-ipsec.patch#L5281-L5288)

用 Go overlay 仅替换单条 ioctl，连续返回四次 `EINVAL`，第五次用 `EIO` 终止。一次调用实际进入五次单条提交。真机触发频率未知。

建议直接返回参数错误。需要兼容旧驱动时，最多尝试一次不再分派给单条路径的批量请求。分别覆盖 `EINVAL` 和 `ENOTTY`。

## 中优先级

### M1 FIT 验收会放过缺失的默认启动配置

`bug` · [src/image.rs 第 8 至 52 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/src/image.rs#L8-L52)

`fit()` 枚举 `/images`，检查内核、设备树和救援 ramdisk，却没有解析 `/configurations/default` 的引用。用 `mkimage` 构造带目标板 DTB、单个内核和配置 `conf-1` 的测试 FIT。复制后用下列命令只改变默认配置。隔离副本内调用真实的 `fit(path, tmp, false)`，两份都返回 `Ok(())`。

```sh
fdtput -t s broken.itb /configurations default absent
fdtget broken.itb /configurations default
fdtget -l broken.itb /configurations
```

后两条命令分别返回 `absent` 和 `conf-1`。建议沿默认配置解析内核、DTB 和救援 ramdisk 的引用，校验被选中的组件。增加默认节点或组件引用缺失的反例。

### M2 慢速版本查询会让 LuCI 提前结束下载流程

`bug` · [patches/zwrt/0002-fwupdate.patch 第 317 至 350 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/zwrt/0002-fwupdate.patch#L317-L350)

下载进程完成在线复核后才写 `downloading`。RPC 启动后台任务一秒后读取状态，页面收到 `none` 或 `failed` 就停止轮询。让模拟的发布查询延迟三秒，第一次 RPC 返回 `none`，随后同一任务进入 `ready`。页面已报失败，后续安装也不会继续。[RPC 返回时机](https://github.com/fxfall/ZWRT/blob/c30d78536dc16669bb247e85bb5248e023d63c21/package/utils/luci-app-fwupdate/root/usr/libexec/rpcd/luci.fwupdate#L40-L45) · [页面轮询](https://github.com/fxfall/ZWRT/blob/c30d78536dc16669bb247e85bb5248e023d63c21/package/utils/luci-app-fwupdate/htdocs/luci-static/resources/view/system/fwupdate.js#L146-L169)

建议在联网前登记本次任务并返回可轮询的检查状态。用慢响应和上次失败记录分别验证首次状态、取消和完成。

### M3 Prism 诊断页渲染中断

`bug` · [patches/zwrt/0001-prism.patch 第 128 至 165 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/zwrt/0001-prism.patch#L128-L165)

补丁移除了 `github_channel` 选项的创建语句，却保留了 `o.default = 'stable'`。同一组 LuCI 表单和 DOM 替身下，上游 `diag.js` 的 `render()` 正常完成。应用补丁后在生成文件第 315 行抛出 `TypeError: Cannot set properties of undefined (setting 'default')`。页面无法显示日志和诊断结果。

建议删除残留赋值，在补丁应用后以空状态和正常状态调用 `render()`，检查表单、日志区和自检区都能生成。

### M4 NNP 直连计数会增长，但驱动没有写入目的地址

`bug` · [patches/sing-box/0001-zxsec.patch 第 3180 至 3187 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L3180-L3187) · [提交接口](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L11494-L11525) · [README.md 第 16 至 22 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/README.md#L16-L22)

Go 在 ioctl 成功后按批次大小累加 `npu_elements_synced`。对照锁定的 ZWRT，`DIRECT_BATCH` 只读取每项的 `is_del`，增减 `tun_direct_entries` 后释放数组。这个分支没有使用 IP 和 TTL。原生服务还会跳过 Prism 动态集合。因此这个计数只能证明驱动接收了请求，无法证明目的地址已进入转发表。[驱动处理器](https://github.com/fxfall/ZWRT/blob/c30d78536dc16669bb247e85bb5248e023d63c21/package/kernel/nnp/src/nnp_ctl_cdev.c#L2193-L2228) · [兼容命令分派](https://github.com/fxfall/ZWRT/blob/c30d78536dc16669bb247e85bb5248e023d63c21/package/kernel/nnp/src/nnp_ctl_cdev.c#L2283-L2316) · [原生模式分支](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0002-zwrt-nnp.patch#L6-L14)

建议把提交数和已安装条目数分开，按驱动实际能力修订说明。实机验收要核对两个不同目的 IP、同址刷新和到期后的表项及转发结果。

### M5 NNP 短暂失败后，同一地址可能等 15 分钟才重试

`bug` · [patches/sing-box/0002-zwrt-nnp.patch 第 9 至 11 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0002-zwrt-nnp.patch#L9-L11) · [入队逻辑](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L3065-L3082) · [设备退避](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L3161-L3193)

原生服务开启 `SINGBOX_NO_PRISM_NFT`。地址入队时已记录去重时间。设备打开或提交失败后，工作线程设置两秒退避，随后直接进入下一轮，失败地址仍占用 15 分钟的去重窗口。

用模拟时钟让首次打开返回 `ENODEV`。三秒后再次提交原地址和一个新地址，观察到三次候选、一次去重和一次成功提交。只有新地址到达已恢复的设备。建议在原生模式下撤销失败和退避期间跳过的地址时间戳，保留设备级退避。

### M6 并发读取诊断数据会改变进程的 GC 配置

`bug` · [patches/sing-box/0001-zxsec.patch 第 4665 至 4681 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L4665-L4681) · [诊断入口](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L7740-L7747)

`currentZXSecMemoryStats()` 先用 `debug.SetGCPercent(100)` 取旧值，再写回旧值。普通并发采样未触发。用 Go overlay 在两次写入之间加入调度屏障，强制两个读取者依次保存 50 和 100，再按相同顺序恢复。最终进程的 GC 目标从 50 变为 100，后续采样也会沿用新值。

建议通过锁定 Go 版本的只读指标 `/gc/gogc:percent` 取值。回归时同时检查每次快照和采样结束后的进程设置。

### M7 Shadowsocks 加速路径可能跳过 WebSocket 封装

`bug` · [patches/sing-box/0001-zxsec.patch 第 4804 至 4826 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L4804-L4826) · [写入路径](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L13656-L13688)

在启用 SEC、使用支持批处理的 Shadowsocks 方法和 `v2ray-plugin` WebSocket 且 `mux=0` 时，握手通过插件连接。后续 `extractRawConn` 沿 `Upstream()` 取到底层 TCP 套接字。硬件批处理成功后，直接 `writev` 会跳过 WebSocket 成帧，可能造成连接中断。[插件选择](https://github.com/SagerNet/sing-box/blob/68c269c0f816ab3740a29f8531ba544e56694506/transport/sip003/v2ray.go#L65-L104) · [连接包装](https://github.com/SagerNet/sing-box/blob/68c269c0f816ab3740a29f8531ba544e56694506/transport/v2raywebsocket/conn.go#L103-L132)

环回 TCP 上用实际的 `WebsocketConn` 调用提取函数，得到 `raw=true`。硬件提交后的传输行为由代码追踪得出。建议只对明确允许替换读写操作的连接使用原始套接字，其余保留包装层的读写接口。用带帧封装的连接验证对端能持续收发。

### M8 大帧处理到一半失败时，软件回退会读到被覆盖的输入

`bug` · [patches/sing-box/0001-zxsec.patch 第 10875 至 10897 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L10875-L10897) · [调用方](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L10934-L10937) · [软件回退](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L12293-L12300)

静态追踪发现，输入输出共用缓冲区时，每段成功就写回结果。若后续设备请求失败，软件路径重新读取整段输入，前半段已经改变，合法响应也可能处理失败。锁定的 `sing-shadowsocks2` 在读取 Shadowsocks 2022 首次响应时会原地处理数据。[调用位置](https://github.com/SagerNet/sing-shadowsocks2/blob/5a07ac6276e6750648e9b4698b562a8bb397307b/shadowaead_2022/method.go#L301-L309) · [缓冲区用法](https://github.com/SagerNet/sing-shadowsocks2/blob/5a07ac6276e6750648e9b4698b562a8bb397307b/internal/shadowio/reader.go#L42-L65)

建议在整次操作成功后统一写回，或在开始前为重叠缓冲区选择软件路径。回归时模拟第二段设备繁忙，对比完整软件处理的结果。此项未做实机验证。

### M9 无效的内核交接目录仍触发工具链下载

`bug` · [src/main.rs 第 141 至 147 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/src/main.rs#L141-L147) · [src/build.rs 第 152 至 153 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/src/build.rs#L152-L153) · [src/sing_box.rs 第 48 至 65 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/src/sing_box.rs#L48-L65)

`build full --core-from DIR` 先判断目录是否存在，随后准备 Go 和 Zig，最后才执行交接复核。空目录和空工具缓存下，用记录调用后退出 26 的 `curl` 替身复现。命令报 `tool download: exit status: 26`，掩盖了缺少 `SHA256SUMS` 的输入错误。[输入顺序约定](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/spec/SPEC.md#L17-L21)

建议先复核清单、提交和版本，成功后再准备工具链并验证 ELF。给已批准的目录不存在样例补充一个目录存在但缺少清单的用例，断言下载调用次数为零。

### M10 启用本机 Clash 诊断接口时可以漏配独立密钥

`security` · [files/etc/init.d/sb-native 第 25 至 46 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/files/etc/init.d/sb-native#L25-L46)

启动脚本检查了原生 API 的密钥，对可选 Clash 控制器只检查监听地址。若配置了 `127.0.0.1:9090` 却漏填 `experimental.clash_api.secret`，上游会直接放行本机请求。用合成配置运行 ARM64 程序的 `check` 也通过了。原生 API 的密钥不会自动应用于这个监听器。影响范围限于可访问该回环接口的调用方。[运行要求](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/docs/operations.md#L9-L13) · [上游认证逻辑](https://github.com/SagerNet/sing-box/blob/68c269c0f816ab3740a29f8531ba544e56694506/experimental/clashapi/server.go#L204-L212)

建议只在启用该控制器时要求独立的非空密钥。覆盖未启用、启用且漏填、启用且正确配置三种输入。

## 低优先级

| 位置 | 现象与建议 |
| --- | --- |
| [tests/check-zxsec.sh 第 21 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/tests/check-zxsec.sh#L21) | `bug` · 实际控制设备已切换到 [`/dev/nnp`](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0002-zwrt-nnp.patch#L25-L38)。检查脚本仍探测 `/dev/zx279133-ctl`，只有新节点时会误报缺失。建议统一探测路径。 |
| [patches/sing-box/0001-zxsec.patch 第 3366 至 3385 行](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L3366-L3385) | `bug` · `POST /zxsec/reset` 后，`sqm_tunnel_qos_stamped` 仍保留旧值。用临时测试将该计数设为 7，调用 `ResetAllTelemetry()` 后读数仍为 7。建议纳入重置，并断言重置响应中的实际数值。[计数位置](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/patches/sing-box/0001-zxsec.patch#L11370-L11402) |

## 审查范围与验证

使用 Open Code Review 1.15.7 的 `delegation` 模式。本次审查以整个项目为范围。在独立 Linux 仓库中构造空父提交和快照提交，确认快照与 `0faab2f` 的 Git 树相同。对该范围执行 `ocr delegate preview` 和 `ocr delegate rule`。每条记录均按路径和状态核对 Git diff 与检出内容。

| 指标 | 结果 |
| --- | ---: |
| `total_files` 快照跟踪文件 | 213 |
| `reviewable_files` OCR 选中 | 86 |
| `reviewed_files` 已审查 | 86 |
| `skipped_files` 选中后跳过 | 0 |
| `coverage_rate` 已审查数除以选中数 | 100% |
| `excluded_files` 扩展名不受支持 | 127 |

选中范围包括 62 个通用规则文件、1 个工作流、1 个 Cargo 清单、16 个 JSON 文件和 6 个 Rust 文件。另行审查了 3 个 sing-box 补丁和 2 个 ZWRT 补丁，对照锁定源码、设备配置和使用说明追踪调用。补充审查不计入 OCR 比例。可在干净的 Linux 检出中复核文件数和范围。

```bash
git --no-pager ls-tree -r --name-only 0faab2f | wc -l
empty=$(git --no-pager mktree </dev/null)
base=$(git --no-pager commit-tree "$empty" -m "Review baseline")
snapshot=$(git --no-pager commit-tree '0faab2f^{tree}' -p "$base" -m "Review snapshot")
git --no-pager diff --exit-code 0faab2f "$snapshot"
ocr delegate preview --format json --from "$base" --to "$snapshot"
```

### 验证结果

所有编译与测试均在 `ZWRT-Test` 的 Ubuntu 24.04 中运行。

| 检查 | 结果 |
| --- | --- |
| Rust 1.101.0 | `cargo fmt --check`、`cargo check --locked --all-targets`、`cargo clippy --locked --all-targets -- -D warnings` 通过。`cargo test --locked` 通过 8 项。 |
| CLI 和脚本 | `bash ci/spec.sh` 通过 26 个已批准样例。`tests/defaults.sh`、`tests/draft.sh` 和 `tests/test-check-zxsec.sh` 通过。草稿测试采用仓库内置的离线替身。 |
| ARM64 独立包 | `zwrt-build build sing-box` 和 `verify sing-box` 通过。覆盖 Go 测试、静态 ELF、gzip、QEMU 配置、代理与诊断鉴权。另用锁定的面板运行 `tests/dashboard.sh`，静态页面与 API 鉴权均通过。 |
| TUN | 用同份补丁源码编译 Linux 本机程序，在 `unshare -Urn` 中运行 `tests/namespace.sh`。两轮启停均通过，退出后路由规则恢复。 |
| 固件路径 | 两个 ZWRT 补丁均能应用到锁定提交。升级探针使用同版本主机 ucode、实际 RPC 脚本、模拟 UCI、发布数据和系统升级命令。FIT 使用合成组件，LuCI 使用 Node 表单替身。 |

本次未运行 `build full` 的整机镜像编译与解包，也未进行实机启动、刷写或 SEC、NNP 硬件验证。设备行为的判断依据是锁定源码和注明的模拟条件。

### 近期行为变化

相对父提交 `33f1c14`，代理和诊断测试从固定端口 38451、38452 改为按进程号选择 16000 至 25999 内的相邻端口。Dashboard 测试从 40000 至 57999 移到 26000 至 31999。依赖旧端口采集测试流量时需同步调整。[tests/smoke-zxsec.sh](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/tests/smoke-zxsec.sh#L37-L52) · [tests/dashboard.sh](https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/blob/0faab2feb7724d41e1e07f7535cb89a08b1a8a9c/tests/dashboard.sh#L7-L10)
