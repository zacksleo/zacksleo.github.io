---
title: 在鸿蒙PC上进行Flutter开发：全流程踩坑总索引
date: 2026-11-18 09:56:00
tags: [HarmonyOS, Flutter, 在鸿蒙PC上进行Flutter开发]
categories: [鸿蒙, Flutter, 在鸿蒙PC上进行Flutter开发]
author: 少湖
cover: https://blog.shaohushuo.com/images/flutter-ohos.jpg
permalink: /2026/11/18/ohos-pc-flutter-08/
---

## 前言

欢迎加入[开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)。

这是《在鸿蒙PC上进行Flutter开发》系列的第 08 篇，也是总索引。

前七篇按“环境 → 设备 → HAP → AOT → Impeller → 引擎 → 发版”的顺序展开，每一篇末尾都
有该主题的踩坑记录。这一篇做三件事：

1. 把所有问题按阶段编号，方便引用；
2. 给出“症状 → 文章”的速查表；
3. 汇总仍然存在的限制，避免重复踩坑。

> 如果你只想快速定位问题，直接跳到第八节「症状 → 文章 速查表」。

## 一、按阶段分类的问题地图

| 阶段 | 编号前缀 | 主要问题 | 对应文章 |
| --- | --- | --- | --- |
| 环境与工具链 | `E` | NODE_HOME、PATH、JDK、fvm | 01 |
| 设备与首次运行 | `D` | hdc、ohos-local、无线调试、宿主工具 | 02 |
| HAP 构建与安装 | `H` | AGC、bm install、tree-shaking | 03 |
| AOT 与快照 | `A` | 白屏、压缩指针、product/profile | 04 |
| Impeller | `I` | Invalid VkImage、har、ohpm 缓存 | 05 |
| 引擎构建 | `G` | gclient、gn、ninja、签名 | 06 |
| 发版与上传 | `R` | tag、gc、编码、sha256 | 07 |
| 宿主体验 | `L` | 热重载、JIT、锁屏、doctor、打包 | 09/10 |
| 多窗口与桌面能力 | `W` | 窗口宿主、尺寸约束、输入法、点击穿透 | 11 |

![鸿蒙 PC 上运行的 Flutter 应用](/images/ohos-pc/app-running.png)

上图是本系列验证用的 Flutter Demo。所有问题最终都以“应用能否在这台机器上稳定运行”为判据。

## 二、环境与工具链（E）

### 2.1 Node / hvigor / JDK

| 编号 | 现象 | 原因 | 解决 |
| --- | --- | --- | --- |
| E01 | `NODE_HOME is set to an invalid directory` | NODE_HOME 指向 `node` 根目录 | 指向 `node/bin` |
| E02 | `hvigorw: not found` | `hvigor/bin` 不在 PATH | 追加 PATH |
| E03 | Java 版本不兼容 | 默认 JDK 不是 17 | 安装 JDK 17 |
| E04 | 找不到 `default/openharmony` | DEVECO_SDK_HOME 层级错误 | 指向 `command-line-tools/sdk` |

```bash
export NODE_HOME="$HOME/command-line-tools/node/bin"
export DEVECO_SDK_HOME="$HOME/command-line-tools/sdk"
export PATH="$HOME/command-line-tools/hvigor/bin:$HOME/command-line-tools/ohpm/bin:$PATH"
```

### 2.2 fvm

| 编号 | 现象 | 原因 | 解决 |
| --- | --- | --- | --- |
| E05 | `fvm use` 卡死 | 交互提示被吞 | 先建项目再 pin |
| E06 | 找不到 `*-ohos-*` tag | fvm 默认源是官方仓库 | 用 `<alias>/<version>` |
| E07 | `flutter --version` 显示本地路径 | origin 指向本地 | 重设 origin |

```bash
fvm fork list
fvm use <alias>/3.50.0+ohos-1.3.0
```

> fvm 的版本名必须与 SDK 自报串一致；dev 分支没有 tag 时，需要在 fvm 克隆里补本地 tag。

## 三、设备与安装（D）

### 3.1 hdc 与 ohos-local

| 编号 | 现象 | 原因 | 解决 |
| --- | --- | --- | --- |
| D01 | `hdc list targets` 为空 | 本机不是 hdc 设备 | 用 `flutter devices` |
| D02 | 多出 loopback mobile | 去重失效 | 更新 flutter_tools |
| D03 | `UnAuthorized` | 无线调试未授权 | 屏幕点“允许” |
| D04 | 端口变化 | 动态分配 | 读 `persist.hdc.port` |
| D05 | 窗口一闪而过 | 锁屏销毁 | `power-shell wakeup` |

```bash
flutter devices
PORT="$(param get persist.hdc.port)"
hdc tconn "127.0.0.1:$PORT"
```

### 3.2 宿主工具

| 编号 | 现象 | 原因 | 解决 |
| --- | --- | --- | --- |
| D06 | `dart` / `gen_snapshot` 无法执行 | glibc 工具不兼容 | 用 musl 版 |
| D07 | 首次运行变慢 | AOT stamp 失配 | 下载或本地重建 |

```bash
export FLUTTER_OHOS_SKIP_HOST_TOOLS_DOWNLOAD=1
flutter --version
```

## 四、HAP 构建与安装（H）

| 编号 | 现象 | 原因 | 解决 |
| --- | --- | --- | --- |
| H01 | 构建卡在浏览器 | 首次 AGC 登录 | 完成授权 |
| H02 | `bm install` 被拒绝 | 终端 uid 不是 2000 | 走 hdc shell |
| H03 | 启动旧包 | bundle / ability 不对 | 查 module.json5 |
| H04 | tree-shaking 失败 | const_finder 不兼容 | 升级或关闭 |
| H05 | 日志误命中 | `release/Flutter` 包含 `e/Flutter` | 按 PID 过滤 |
| H06 | har 不生效 | ohpm 缓存 | 清 oh_modules |
| H07 | 安装成功但旧版本 | 覆盖安装参数 | `bm install -r` |

```bash
flutter build hap --debug
hdc shell "bm install -p /data/local/tmp/demo -r"
hdc shell "aa start -a EntryAbility -b $BUNDLE"
```

## 五、AOT 与快照（A）

| 编号 | 现象 | 原因 | 解决 |
| --- | --- | --- | --- |
| A01 | release 白屏 | gen_snapshot 目标是 linux | 用 ohos 目标 |
| A02 | `compressed-pointers` 不匹配 | 编译参数不一致 | 加 `dart_use_compressed_pointers=true` |
| A03 | `requires 'product' but VM has 'release'` | profile 用了 product | 用 `gen_snapshot_profile` |
| A04 | vmservice 失败 | 走了 JIT frontend server | 用 AOT frontend server |
| A05 | `Unable to write file: *.aot` | 覆盖已签名快照 | 临时文件 + 原子替换 |
| A06 | tree-shaking 失败 | const_finder 缺失 | 自动跳过 / 关闭 |
| A07 | 改了引擎不生效 | 只换 flutter.har | 换 `arm64_v8a_<mode>.har` |

```bash
head -c 1024 libapp.so | strings | grep -E "product|release|ohos|compressed"
```

## 六、Impeller 与引擎构建（I/G）

### 6.1 Impeller

| 编号 | 现象 | 原因 | 解决 |
| --- | --- | --- | --- |
| I01 | 黑屏 + `Invalid VkImage` | delegate 返回空 VkImage | 传 `nullptr` |
| I02 | 修复不生效 | 只换 flutter.har | 换 arm64_v8a_har |
| I03 | 修复不生效 | ohpm 缓存 | 清 oh_modules |
| I04 | flatbuffers 头缺失 | 不在 ninja 依赖图 | 预生成 |
| I05 | `-Werror` 中断 | BiSheng 告警严格 | 加 `-Wno-float-to-int-overflow` |
| I06 | ninja regen 失败 | PATH 无 gn | 加 gn |
| I07 | `vpython3` 缺失 | PATH 无 shim | 加 `.fakebin` + depot_tools |
| I08 | 黑屏误判 | 锁屏 | `power-shell wakeup` |

```bash
hdc shell "hilog -x" | grep -E "Impeller|Swapchain|first-frame|Invalid VkImage" | tail -30
```

### 6.2 引擎构建

| 编号 | 现象 | 原因 | 解决 |
| --- | --- | --- | --- |
| G01 | gclient 卡住 | googlesource 不可达 | 换镜像 |
| G02 | icu 极慢 | 被限速 | 提前准备 / 换机器 |
| G03 | `STALL DETECTED` | 依赖 fetch 卡住 | 重跑 / 置空 |
| G04 | freetype pin 不存在 | 镜像缺 commit | 置 None |
| G05 | GN 24 处报错 | generated input | 可忽略 |
| G06 | ninja regen 失败 | 无 gn | 加 gn |
| G07 | vpython3 缺失 | 无 shim | 加 PATH |
| G08 | `WriteCodeSignBlock` | 未 strip | `llvm-strip -s` |
| G09 | `Permission denied` | `/tmp` noexec | 放到可执行目录 |
| G10 | `Json::Value` 缺失 | 漏跑 ohos_setup.py | 补跑 |

```bash
python3 src/flutter/attachment/scripts/ohos_setup.py
ninja -C out/ohos_debug_arm64 -j4 flutter/shell/platform/ohos:flutter_har_zip
```

## 七、发版与上传（R）

| 编号 | 现象 | 原因 | 解决 |
| --- | --- | --- | --- |
| R01 | 上传超时 | 默认超时太短 | `GC_TIMEOUT=900` |
| R02 | 上传成功但不挂载 | 字面量 `+` | tag 写 `%2B` |
| R03 | `%252B` 404 | 双编码 | 用 `%2B` |
| R04 | HEAD 401 | CDN 行为 | 用 Range GET |
| R05 | 重复 Release | 历史编码不一致 | 以 assets 数为准 |
| R06 | 无法删除 Release | 平台不支持 | 网页清理 |
| R07 | AOT stamp 不匹配 | tag commit 不一致 | 重建宿主工件 |
| R08 | tag 命名错误 | 用了 `-ohos-` | 用 `+ohos-` |

```bash
GC_TIMEOUT=900 gc release upload "3.50.0%2Bohos-1.3.0" ./* -R oh-flutter/flutter_flutter
curl -sS -L -r 0-1023 ".../3.50.0+ohos-1.3.0/SHA256SUMS" -o /tmp/head.out -w "%{http_code}\n"
```

## 八、症状 → 文章 速查表

| 症状 | 优先看 |
| --- | --- |
| `NODE_HOME is set to an invalid directory` | 第 01 篇 E01 |
| `hdc list targets` 为空 | 第 02 篇 D01 |
| `bm install` 被拒绝 | 第 03 篇 H02 |
| release 白屏 | 第 04 篇 A01 |
| `Snapshot not compatible ... compressed-pointers` | 第 04 篇 A02 |
| `requires 'product' but VM has 'release'` | 第 04 篇 A03 |
| 黑屏 + `Invalid VkImage` | 第 05 篇 I01 |
| 修复后仍黑屏 | 第 05 篇 I02/I03 |
| ninja regen 失败 | 第 05/06 篇 I06/G06 |
| `WriteCodeSignBlock` | 第 06 篇 G08 |
| 上传成功但 Release 没附件 | 第 07 篇 R02 |
| `HEAD` 401 | 第 07 篇 R04 |
| `Reloaded 0 libraries` | 第 10 篇 L01 |
| `Failed to memory map snapshot` | 第 10 篇 L02 |
| 首次 run 报 `buildinfo.json5` 缺失 | 第 10 篇 L03 |
| 锁屏后 `flutter run` 静默卡住 | 第 10 篇 L04 |
| 冷缓存下 `flutter_tools` 连编两遍 | 第 10 篇 L05 |
| 构造 `WindowController` 抛 `UnsupportedError` | 第 11 篇 W01 |
| popup/tooltip 尺寸或位置不对 | 第 11 篇 W02 |
| 多窗口点击穿透到后台 platform view | 第 11 篇 W03 |
| 关闭子窗口后其它窗口无法输入 | 第 11 篇 W04 |
| release 白屏且提示 `Snapshot not compatible` | 第 11 篇 W05 |

> 排查顺序建议：先确认“进程是否活着”，再确认“用的是哪个后端”，最后确认“工件是否真的换了”。

## 九、仍然存在的限制

| 限制 | 说明 | 影响 |
| --- | --- | --- |
| ~~`flutter test` 不可用~~ | 1.3.1 起宿主工具包已修复，见第 09 篇 | 已解除 |
| ~~无 `const_finder`~~ | 1.3.1 起随宿主工具包分发 | 已解除 |
| ~~`impellerc` 为 glibc~~ | 1.3.1 起 shader 可预编译 | 已解除 |
| 热重载曾恒为 `Reloaded 0 libraries` | 1.3.3 修复 FileStat 时间单位 | 已解除 |
| 多窗口 API 需显式开启 | `--enable-windowing`，API 仍标注 experimental | 使用前确认 |
| `dart run` / `dart test` 曾无法加载 JIT 快照 | 1.3.3 修复 mmap 策略 | 已解除 |
| 不能交叉编译其它桌面目标 | 宿主 frontend_server ABI 固定 ohos | 只能构建 ohos 目标 |
| release 后端构建期固定 | 命令行开关被忽略 | 需要改构建配置 |

这些限制不影响“在鸿蒙 PC 上开发 Flutter 应用”，但会影响 CI 与测试策略。

## 十、升级 Flutter 版本时的检查清单

每次升级上游或 OHOS 批次，建议按这个顺序走：

1. `git fetch origin --tags`，checkout 新 tag；
2. `flutter clean`，确认 `bin/cache` 不再引用旧版本；
3. 第一次 `flutter --version`，让宿主工件按新 revision 准备；
4. 重建或重挂载三档 HAR；
5. 跑 debug / profile / release 三档首帧；
6. 更新 URL 清单、README、release notes；
7. 重建 AOT，打包宿主工件；
8. 发 Release，上传并全量 sha256 校验。

| 步骤 | 关键检查 | 失败时看 |
| --- | --- | --- |
| checkout | `git describe --tags` | tag 是否存在 |
| clean | `bin/cache` 时间戳 | 是否残留旧 har |
| host tools | `flutter_tools_aot.stamp` | 第 02 篇 D07 |
| HAR | 三档 `artifacts.zip` | 第 05/06 篇 |
| AOT | 快照头 | 第 04 篇 |
| 发版 | assets 数量 | 第 07 篇 |

```bash
git fetch origin --tags
git checkout 3.50.0+ohos-1.4.0
flutter clean
flutter --version
flutter devices
```

> 升级时最忌讳“只换 Flutter 代码、不换引擎工件”。只要引擎 C++ 有改动，三档 HAR 就必须
> 重新构建。

## 十一、问题定位方法论

遇到“应用不正常”时，按下面五步收集证据，不要一上来就改代码：

### 11.1 确认进程

```bash
hdc shell "pidof $BUNDLE"
```

进程不在 → 安装/启动问题；进程在 → 渲染或 Dart 问题。

### 11.2 确认后端

```bash
hdc shell "hilog -x" | grep -E "Impeller|Skia|EGLSurface" | tail -10
```

先确定是 Impeller 还是 Skia，再决定看第 04 篇还是第 05 篇。

### 11.3 确认工件

```bash
sha256sum bin/cache/artifacts/engine/ohos-arm64/arm64_v8a_debug.har
find ohos/oh_modules -name 'arm64_v8a_*.har' | head
```

本地缓存与工程缓存是否一致，决定了“修复有没有真的生效”。

### 11.4 确认快照

```bash
head -c 1024 libapp.so | strings | grep -E "product|release|ohos|compressed"
```

profile / release 问题优先看快照头。

### 11.5 确认安装

```bash
hdc shell "bm dump -n $BUNDLE" | head -20
```

确认安装的版本、bundle name 与 ability 是否正确。

| 证据 | 说明 | 下一步 |
| --- | --- | --- |
| 进程不存在 | 启动失败 | 看第 03 篇 |
| 进程存在但黑屏 | 渲染失败 | 看第 05 篇 |
| 白屏无报错 | AOT/资源 | 看第 04 篇 |
| 日志有 `Invalid VkImage` | Impeller | 第 05 篇 |
| 快照头不对 | AOT | 第 04 篇 |

### 11.6 记录证据

排查结束后把证据留档，避免下次重复试错：

```bash
mkdir -p /tmp/ohos-evidence
flutter --version > /tmp/ohos-evidence/version.txt 2>&1
flutter devices > /tmp/ohos-evidence/devices.txt 2>&1
hdc shell "hilog -x" | tail -200 > /tmp/ohos-evidence/hilog.txt
sha256sum bin/cache/artifacts/engine/ohos-arm64/*.har > /tmp/ohos-evidence/hars.txt
```

> 证据比结论更重要：同一个现象可能由不同原因导致，保留原始输出才能快速复核。

## 十二、小结

这次适配的问题可以归纳为五类：

1. **工具链约定不一致**（NODE_HOME、PATH、JDK）；
2. **设备模型差异**（hdc 不列本机）；
3. **执行环境差异**（musl、签名、noexec）；
4. **AOT 配套差异**（gen_snapshot、快照头、product/profile）；
5. **发布平台差异**（tag 编码、超时、HEAD 401）。

把这几类理解清楚，后续升级 Flutter 版本时，大部分问题都能快速定位。

## 本篇踩坑记录

### 1. 只验证 debug

- **现象**：debug 正常，release 白屏。
- **原因**：AOT 链路没验证。
- **解决**：三档都跑首帧。

### 2. 只看进程不看画面

- **现象**：进程活着、VM Service 也在，但黑屏。
- **原因**：渲染后端没出首帧。
- **解决**：看 `first-frame fired` 与 `Swapchain` 日志。

### 3. 只换 flutter.har

- **现象**：引擎改了没效果。
- **原因**：应用消费 `arm64_v8a_<mode>.har`。
- **解决**：两个都换。

### 4. 不清 ohpm 缓存

- **现象**：har 换了，oh_modules 还是旧的。
- **原因**：版本号不变，ohpm 命中缓存。
- **解决**：清 `.ohpm` 与 lock。

### 5. 用字面量 + 上传

- **现象**：上传日志成功，Release 没附件。
- **原因**：gc 不编码。
- **解决**：用 `%2B`。

### 6. 用 HEAD 判断文件

- **现象**：401 以为文件不存在。
- **原因**：CDN HEAD 行为。
- **解决**：Range GET 或全量下载。

### 7. 忘记 strip 再签名

- **现象**：`WriteCodeSignBlock`。
- **原因**：签名工具要求先 strip。
- **解决**：`llvm-strip -s`。

### 8. 把 /tmp 当可执行目录

- **现象**：签名工具 `Permission denied`。
- **原因**：`/tmp` noexec。
- **解决**：放到 `bin/cache/ohos-host-tools`。

### 9. 锁屏当崩溃

- **现象**：窗口一闪而过。
- **原因**：锁屏销毁窗口。
- **解决**：解锁屏幕；1.3.3 起 `flutter run` 会在 30 秒内直接报锁屏原因。

### 10. tag 命名用错分隔符

- **现象**：发布出去但用户装不上。
- **原因**：用了 `-ohos-` 而不是 `+ohos-`。
- **解决**：统一 `3.50.0+ohos-1.3.0`。

## 相关资源

- [开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)
- [Flutter OHOS 仓库](https://atomgit.com/oh-flutter/flutter_flutter)
- [Flutter OHOS Releases](https://atomgit.com/oh-flutter/flutter_flutter/releases)
- [3.50.0+ohos-1.3.0 Release](https://atomgit.com/oh-flutter/flutter_flutter/releases/tag/3.50.0+ohos-1.3.0)
- [HarmonyOS PC 开发指南](https://atomgit.com/oh-flutter/flutter_flutter/blob/oh-3.50-dev/docs/ohos-pc-development.md)
- [DevEco Studio 文档](https://developer.huawei.com/consumer/cn/deveco-studio/)
- [bm 工具文档](https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/bm-tool.md)
- 系列文章：
  - [01 环境搭建与工具链准备](/2026/11/18/ohos-pc-flutter-01/)
  - [02 让本机成为 ohos-local 设备](/2026/11/18/ohos-pc-flutter-02/)
  - [03 HAP 构建、签名、安装与日常开发](/2026/11/18/ohos-pc-flutter-03/)
  - [04 profile / release 构建与 AOT 白屏修复](/2026/11/18/ohos-pc-flutter-04/)
  - [05 Impeller 黑屏根因与修复](/2026/11/18/ohos-pc-flutter-05/)
  - [06 引擎源码构建与三档 HAR 产物](/2026/11/18/ohos-pc-flutter-06/)
  - [07 版本发布、工件上传与 PR 流程](/2026/11/18/ohos-pc-flutter-07/)
  - [09 flutter test、图标裁剪与 shader 预编译修复](/2026/11/18/ohos-pc-flutter-09/)
  - [10 热重载、JIT 与 1.3.3 宿主修复批次](/2026/11/18/ohos-pc-flutter-10/)
  - [11 多窗口、输入链路与 1.4.0 引擎批次](/2026/12/03/ohos-pc-flutter-11/)

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！
