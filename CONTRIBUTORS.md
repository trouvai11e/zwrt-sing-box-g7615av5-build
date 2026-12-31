# Contributors

| 参与者 | 职责 |
| --- | --- |
| [trouvai11e](https://github.com/trouvai11e) | 需求、行为样例审批、代码审查、手动发起构建和最终发布 |
| Codex | Rust 构建管理、补丁迁移、工作流和验收测试协助 |
| github-actions[bot] | 手动工作流的自动化构建、验证与 Release 草稿操作 |

GitHub 自动统计实际贡献。创建草稿不会创建 Git 提交。构建流程不会代机器人向默认分支提交代码。

## 上游与许可

- [sing-box](https://github.com/SagerNet/sing-box/tree/68c269c0f816ab3740a29f8531ba544e56694506) 和 [定制内核许可](licenses/sing-box.txt)。保留补丁中的原始版权与 SPDX 信息。
- [ZWRT](https://github.com/fxfall/ZWRT/tree/c30d78536dc16669bb247e85bb5248e023d63c21) 和其中的 Prism、OpenWrt 组件依各自许可证分发。
- [官方 Dashboard](https://github.com/SagerNet/sing-box-dashboard/tree/32dbf1c247447a3bfd972c9f545c661ae12e7e56) 的静态资源与 licenses 目录一同打包。
- ZWRT 的 NNP 微码另有[非商业分发条款](https://github.com/fxfall/ZWRT/blob/c30d78536dc16669bb247e85bb5248e023d63c21/package/firmware/zte/LICENSE.nnp-firmware)。保留原二进制、配套清单和声明。该提交的 zx279133 子目录与顶层 SHA256SUMS 记录不一致，构建以顶层记录和实际微码比对。公开发布前应核对所有组件的源码、声明和分发义务。
