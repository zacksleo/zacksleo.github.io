---
title: 在鸿蒙PC上进行Flutter开发：Impeller 黑屏根因与修复
date: 2026-11-18 08:35:00
tags: [HarmonyOS, Flutter, 在鸿蒙PC上进行Flutter开发]
categories: [鸿蒙, Flutter, 在鸿蒙PC上进行Flutter开发]
author: 少湖
cover: https://blog.shaohushuo.com/images/flutter-ohos.jpg
permalink: /2026/11/18/ohos-pc-flutter-05/
---

## 前言

欢迎加入[开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)。

Flutter 3.50 在桌面端默认使用 Impeller（Vulkan）渲染。对鸿蒙 PC 来说，这本来是个好消息：
Vulkan 路径更现代，理论上性能更好。但实际跑起来却是——**应用启动了，窗口也有，但画面全黑**。

更让人困惑的是：`flutter run` 不报错，VM Service 也连上了，日志里只有一行不太起眼的：

```text
Impeller could not acquire a Vulkan frame on this device ("Invalid VkImage given by the embedder").
```

这一篇会把这条日志追到底：Impeller 的 Vulkan surface 在 3.50 里怎么走、为什么 HarmonyOS
embedder 传的 delegate 会返回空 `VkImage`、修法为什么是 `nullptr`，以及修完之后如何验证。

## 一、黑屏现象与日志

复现方式很直接：

```bash
flutter run -d ohos-local --enable-impeller
```

窗口出现，但内容全黑。hilog 里能看到：

```text
Using the Impeller rendering backend (Vulkan)
Impeller could not acquire a Vulkan frame on this device
("Invalid VkImage given by the embedder")
```

![终端中的 Invalid VkImage 日志](/images/ohos-pc/05-impeller-terminal.png)

上图是当时的真实终端截图：Dart VM Service 已经就绪，但 Impeller 报
`Invalid VkImage given by the embedder`，窗口保持黑色。

关键信息只有一句：**embedder 给的 `VkImage` 无效**。

| 现象 | 日志 | 含义 |
| --- | --- | --- |
| 全黑窗口 | `Invalid VkImage given by the embedder` | delegate 返回空 VkImage |
| 无 `first-frame fired` | 首帧没有提交 | 渲染链路没走通 |
| Skia 正常 | `ohos_surface_gl_skia` / `create EGLSurface` | 只有 Impeller 路径有问题 |
| 进程存活 | VM Service 可连 | 不是 Dart 崩溃 |

> 这一类问题的典型特征是：**进程活着、VM Service 活着、就是不出画面**。

## 二、3.50 的 Impeller Vulkan 渲染路径

### 2.1 Skia 回退路径

Skia/GL 路径下，HarmonyOS embedder 自己创建 EGLSurface，然后把 surface 交给 Skia：

```text
OHOSSurfaceGL → EGLSurface → Skia → first-frame fired
```

这条路径历史悠久，稳定性好，所以加上 `--no-enable-impeller` 通常能正常显示。

### 2.2 Impeller delegate 路径

Impeller 路径下，`GPUSurfaceVulkanImpeller` 支持两种模式：

1. **delegate 模式**：由 embedder 提供 `AcquireImage()`，Impeller 使用 delegate 返回的
   `VkImage`；
2. **native swapchain 模式**：`delegate == nullptr`，Impeller 自己驱动原生 swapchain。

问题就出在第 1 种模式：HarmonyOS embedder 的 delegate 在 3.50 里返回了空 `VkImage`。

## 三、根因：delegate 的 AcquireImage 返回空 VkImage

### 3.1 日志证据

```text
Impeller could not acquire a Vulkan frame on this device
("Invalid VkImage given by the embedder")
```

这说明 `AcquireImage()` 返回的 `VkImage` 是 `VK_NULL_HANDLE`，或者是一个无效句柄。

### 3.2 为什么返回空

在 3.50 的实现里，`OHOSSurfaceVulkanImpeller` 把自己作为 delegate 传给
`GPUSurfaceVulkanImpeller`。但它的 `AcquireImage()` 并没有真正实现“从原生 swapchain
取一帧”的逻辑，于是返回空。

而 `GPUSurfaceVulkanImpeller` 只要发现 `delegate != nullptr`，就会走 delegate 分支，
不会回退到 native swapchain。结果就是：**明明引擎有可用的 native swapchain，却被迫使用
一个返回空 VkImage 的 delegate**。

> 本质上是“能力探测”与“实际实现”不一致：delegate 存在，但不可用。

## 四、修复：三处构造统一传 nullptr

### 4.1 修复前

```cpp
// 伪代码：OHOSSurfaceVulkanImpeller 把自己作为 delegate
GPUSurfaceVulkanImpeller surface(
    /* delegate = */ this,
    /* ... */);
```

### 4.2 修复后

```cpp
// 三处 surface 构造统一传 nullptr，让 Impeller 驱动 native swapchain
GPUSurfaceVulkanImpeller surface(
    /* delegate = */ nullptr,
    /* ... */);
```

修复点在：

```text
engine/src/flutter/shell/platform/ohos/ohos_surface_vulkan_impeller.cpp
```

三处构造都要改，不能只改一处；否则某些窗口生命周期下仍会走 delegate 分支。

> 这个修复编译进 `libflutter.so`，所以**只改源码不重建 HAR 是不会生效的**。

## 五、重建三档 HAR

Impeller 修复属于引擎 C++ 改动，必须重新产出 `flutter.har` 与 `arm64_v8a_<mode>.har`。

三档构建：

```bash
cd engine/src
for mode in ohos_debug_arm64 ohos_profile_arm64 ohos_release_arm64; do
  ninja -C "out/$mode" -j4 flutter/shell/platform/ohos:flutter_har_zip
done
```

产物：

```text
out/ohos_debug_arm64/zip_archives/ohos-arm64/artifacts.zip
out/ohos_profile_arm64/zip_archives/ohos-arm64-profile/artifacts.zip
out/ohos_release_arm64/zip_archives/ohos-arm64-release/artifacts.zip
```

每个 zip 里包含：

| 文件 | 作用 |
| --- | --- |
| `flutter.har` | 插件 / embedding 依赖 |
| `arm64_v8a_<mode>.har` | 应用真正消费的引擎 |
| `flutter_embedding_<mode>.har` | embedding 层 |
| `LICENSE.flutter_har_zip.md` | 许可证 |

## 六、为什么只换 flutter.har 不生效

这是本系列最容易被忽略的坑之一：

```text
应用实际加载的是 arm64_v8a_<mode>.har，不是 flutter.har。
```

`flutter.har` 是给插件/embedding 用的；应用运行时用的是 `arm64_v8a_debug.har` /
`arm64_v8a_profile.har` / `arm64_v8a_release.har`。

所以替换时要同步：

```bash
ENGINE=engine/src/out
CACHE=bin/cache/artifacts/engine

cp "$ENGINE/ohos_debug_arm64/flutter.har"   "$CACHE/ohos-arm64/flutter.har"
cp "$ENGINE/ohos_debug_arm64/arm64_v8a_debug.har" "$CACHE/ohos-arm64/arm64_v8a_debug.har"

cp "$ENGINE/ohos_profile_arm64/flutter.har" "$CACHE/ohos-arm64-profile/flutter.har"
cp "$ENGINE/ohos_profile_arm64/arm64_v8a_profile.har" "$CACHE/ohos-arm64-profile/arm64_v8a_profile.har"

cp "$ENGINE/ohos_release_arm64/flutter.har" "$CACHE/ohos-arm64-release/flutter.har"
cp "$ENGINE/ohos_release_arm64/arm64_v8a_release.har" "$CACHE/ohos-arm64-release/arm64_v8a_release.har"
```

### 6.1 确认应用加载了哪个 har

在工程的 `ohos/oh_modules` 里能看到实际解包的 har：

```bash
find ohos/oh_modules -name 'arm64_v8a_*.har' -o -name 'flutter.har' | head
```

如果这里还是旧版本，说明替换没有进入工程缓存。

## 七、ohpm 缓存与版本号

`oh-package.json5` 里 har 的版本号通常带 commit 后缀：

```json5
{
  "dependencies": {
    "@ohos/flutter_ohos": "file:./har/flutter.har"
  }
}
```

如果版本号没变，ohpm 不会重新解包。清缓存：

```bash
rm -rf ohos/oh_modules/.ohpm/flutter_native_*
rm -rf ohos/oh_modules/@ohos+flutter_ohos*
rm -f ohos/oh-package-lock.json5
flutter clean
flutter pub get
```

然后再 `flutter run`。

> 判断是否真的换了 har：看 `oh_modules` 里 `flutter_native_*` 的时间戳，或直接比对
> `arm64_v8a_<mode>.har` 的 sha256。

## 八、platformDefaultImpeller 与回退开关

修复并验证通过后，可以把 Impeller 设为默认：

```dart
// packages/flutter_tools/lib/src/ohos/ohos_local_device.dart
@override
bool? get platformDefaultImpeller => true;
```

回退到 Skia：

```bash
flutter run -d ohos-local --no-enable-impeller
```

| 场景 | 参数 | 后端 |
| --- | --- | --- |
| 默认 | 无 | Impeller |
| 回退 | `--no-enable-impeller` | Skia/GL |
| 旧 har 验证 | `--enable-impeller` | 会黑屏 |

> release 模式的渲染后端由构建期决定，命令行开关会被忽略。

## 九、验证：Swapchain / first-frame

运行后过滤日志：

```bash
hdc shell "hilog -x" | grep -E "Impeller|Swapchain|first-frame|Invalid VkImage" | tail -30
```

期望看到：

```text
Using the Impeller rendering backend (Vulkan)
OHOS: Swapchain uses A2B10G10R10UnormPack32
Rasterizer::Setup done.
first-frame fired
```

并且 **没有**：

```text
Invalid VkImage given by the embedder
```

![修复后 Impeller 正常渲染的 Flutter Demo](/images/ohos-pc/app-running.png)

上图是修复后应用正常渲染的窗口。可以配合 hilog 里的 `Swapchain uses A2B10G10R10UnormPack32`
与 `first-frame fired` 一起作为验证证据。

### 9.1 如何判断当前用的是哪个后端

| 后端 | 关键日志 |
| --- | --- |
| Impeller | `Using the Impeller rendering backend (Vulkan)`、`Swapchain uses ...` |
| Skia | `ohos_surface_gl_skia`、`create EGLSurface` |
| Impeller 失败 | `Invalid VkImage given by the embedder`、无 `first-frame` |

最稳妥的方式是同时看“出现什么”和“没有什么”：

```bash
hdc shell "hilog -x" | grep -E "Impeller|Skia|EGLSurface|first-frame|Invalid VkImage" | tail -40
```

### 9.2 三种常见误判

1. **锁屏**：窗口被销毁，看起来像黑屏；先 `power-shell wakeup`。
2. **旧 har**：`oh_modules` 里还是旧文件；清 ohpm 缓存。
3. **release 后端固定**：release 忽略命令行开关；用 debug 验证 Impeller。

## 十、修复后的三档回归

Impeller 修复不能只验证 debug。三档都要跑一遍：

```bash
flutter run -d ohos-local                         # debug
flutter build hap --profile && flutter install -d ohos-local
flutter build hap --release && flutter install -d ohos-local
```

| 模式 | 期望 | 额外检查 |
| --- | --- | --- |
| debug | Impeller 首帧 | `Swapchain uses A2B10G10R10UnormPack32` |
| profile | 首帧 + 无快照错误 | 快照头 `release ... ohos` |
| release | 正常渲染 | 快照头 `product ... ohos` |

如果只有 release 黑屏，优先怀疑 AOT（第 04 篇），而不是 Impeller；如果只有 debug 黑屏，
优先怀疑 har 与 ohpm 缓存。

## 十一、修复与发布检查清单

修复 Impeller 不是改完代码就结束，发布前按下面清单走：

1. 三处 surface 构造都改成 `nullptr`；
2. 三档 HAR 全部重建，不只 debug；
3. `flutter.har` 与 `arm64_v8a_<mode>.har` 同步替换；
4. 清理 `oh_modules` 与 `oh-package-lock.json5`；
5. debug / profile / release 各跑一次首帧；
6. 确认日志没有 `Invalid VkImage`；
7. 把 `platformDefaultImpeller` 设为 `true`；
8. 更新 Release 工件与文档。

发布前自检：

```bash
for mode in debug profile release; do
  echo "== $mode"
  hdc shell "hilog -x" | grep -E "first-frame|Invalid VkImage" | tail -3
done
```

| 检查项 | 通过标准 |
| --- | --- |
| debug 首帧 | `first-frame fired` |
| profile 首帧 | `first-frame fired` + 快照头 `release` |
| release 渲染 | 窗口正常，无白屏 |
| 日志 | 无 `Invalid VkImage` |
| 默认后端 | `platformDefaultImpeller == true` |

> 建议把这份清单直接写进发版 PR 的验证记录，避免下次只验证 debug。

## 十二、小结

Impeller 黑屏不是“Flutter 不支持鸿蒙”，而是 3.50 的 Vulkan surface 在 delegate 模式下
拿不到有效 `VkImage`：

- `GPUSurfaceVulkanImpeller` 只有 `delegate == nullptr` 时才走 native swapchain；
- HarmonyOS embedder 传了 delegate，但 `AcquireImage()` 返回空；
- 修法是三处构造统一传 `nullptr`；
- 必须重建三档 HAR，并替换 `arm64_v8a_<mode>.har`；
- ohpm 缓存不刷新会让修复“看起来没生效”。

下一篇进入引擎构建：如何在鸿蒙 PC 上从 gclient 同步到三档 HAR 产物。

## 本篇踩坑记录

### 1. Invalid VkImage given by the embedder

- **现象**：Impeller 窗口全黑，日志报 `Invalid VkImage`。
- **原因**：embedder delegate 的 `AcquireImage()` 返回空 `VkImage`。
- **解决**：`ohos_surface_vulkan_impeller.cpp` 三处构造传 `nullptr`，重建 HAR。

### 2. 只替换 flutter.har

- **现象**：改了引擎，应用行为没变。
- **原因**：应用实际加载 `arm64_v8a_<mode>.har`。
- **解决**：同步替换 `flutter.har` 与 `arm64_v8a_<mode>.har`。

### 3. ohpm 不重新解包

- **现象**：har 已替换，`oh_modules` 里还是旧文件。
- **原因**：har 版本号不变，ohpm 命中缓存。
- **解决**：删除 `oh_modules/.ohpm` 与 `oh-package-lock.json5` 后重跑。

### 4. flatbuffers 头缺失

- **现象**：ninja 编译 Impeller 时报找不到 `*.flatbuffers.h`。
- **原因**：flatc 产物不在 ninja 依赖图里。
- **解决**：先显式生成 flatbuffers 头，再编译 har。

### 5. BiSheng clang 的 -Werror

- **现象**：float→int 告警在 `-Werror` 下中断构建。
- **原因**：BiSheng clang 15 对 Impeller 的告警更严格。
- **解决**：目标工具链加 `-Wno-float-to-int-overflow`。

### 6. gn regen 找不到 gn

- **现象**：ninja 报 `rebuilding 'build.ninja' failed`。
- **原因**：PATH 里没有真正的 `gn`。
- **解决**：把自举的 `gn-src/out/gn` 加进 PATH，或确保 `build.ninja.stamp` 最新。

### 7. vpython3 缺失

- **现象**：构建脚本报 `vpython3: inaccessible or not found`。
- **原因**：只加了 gn，没有加 depot_tools / shim。
- **解决**：把 `.fakebin`（vpython3 shim）与 depot_tools 加进 PATH，并保证 ninja 来自 harmonybrew。

### 8. 锁屏误判为黑屏

- **现象**：窗口刚出现就黑/消失。
- **原因**：锁屏触发窗口销毁。
- **解决**：`power-shell wakeup` 后再运行。

## 相关资源

- [开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)
- [Flutter OHOS 仓库](https://atomgit.com/oh-flutter/flutter_flutter)
- [Flutter OHOS Releases](https://atomgit.com/oh-flutter/flutter_flutter/releases)
- [HarmonyOS PC 开发指南](https://atomgit.com/oh-flutter/flutter_flutter/blob/oh-3.50-dev/docs/ohos-pc-development.md)
- [Impeller 官方文档](https://docs.flutter.dev/perf/impeller)
- [Skia 官方文档](https://skia.org/docs/)
- [bm 工具文档](https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/bm-tool.md)
- 上一篇：[profile / release 构建与 AOT 白屏修复](/2026/11/18/ohos-pc-flutter-04/)
- 下一篇：[引擎源码构建与三档 HAR 产物](/2026/11/18/ohos-pc-flutter-06/)

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！
