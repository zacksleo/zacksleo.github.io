---
title: 在鸿蒙PC上进行Flutter开发：引擎源码构建与三档 HAR 产物
date: 2026-11-18 09:42:00
tags: [HarmonyOS, Flutter, 在鸿蒙PC上进行Flutter开发]
categories: [鸿蒙, Flutter, 在鸿蒙PC上进行Flutter开发]
author: 少湖
cover: https://blog.shaohushuo.com/images/flutter-ohos.jpg
permalink: /2026/11/18/ohos-pc-flutter-06/
---

## 前言

欢迎加入[开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)。

前五篇解决的是“应用侧”问题：环境、设备、HAP、AOT、Impeller。但只要引擎 C++ 有改动
（比如 Impeller 的 surface 修复），就必须进入“引擎侧”：**在鸿蒙 PC 上从源码构建三档 HAR**。

官方脚本 `./ohos -n config compile har` 在标准 Linux / macOS 上可以跑，但在 HarmonyOS PC
上会遇到三类问题：

1. 网络：`flutter.googlesource.com` / `skia.googlesource.com` / `dart.googlesource.com` 不可达；
2. 工具：cipd 的 gn / ninja / clang 在 musl aarch64 上不能用；
3. 执行：宿主工具必须 strip + 签名，否则内核拒绝执行。

这一篇记录我们实际走通的替代路径，目标是产出：

```text
ohos-arm64/artifacts.zip
ohos-arm64-profile/artifacts.zip
ohos-arm64-release/artifacts.zip
```

## 一、引擎工作区与 gclient

Flutter 引擎使用 gclient 管理依赖。`engine/scripts/ohos.gclient` 是官方配置，solution 指向
仓库根，deps_file 是 `DEPS_ohos`。

在仓库外建一个工作区，例如：

```bash
mkdir -p "$HOME/oh-eng"
cd "$HOME/oh-eng"
cp /path/to/flutter_flutter/engine/scripts/ohos.gclient .gclient
```

`.gclient` 的关键字段：

```python
solutions = [{
    "name": ".",
    "url": "/path/to/flutter_flutter",
    "deps_file": "DEPS_ohos",
    "managed": False,
    "custom_vars": {},
    "custom_deps": {},
    "safesync_url": "",
}]
```

然后同步：

```bash
python3 /path/to/depot_tools/gclient.py sync --nohooks -j 8 --no-history
```

> 本机没有 `chrome-infra-packages.appspot.com` 直连时，直接用 `python3 gclient.py`
> 绕过 vpython 包装，往往比 `gclient` 脚本更稳。

## 二、国内网络下的依赖替换

### 2.1 skia / dart 镜像

| 依赖 | 处理 |
| --- | --- |
| `third_party/skia` | `DEPS_ohos` 已指向 GitCode 镜像，自带完整 `third_party/` |
| `third_party/dart` | 指向 `atomgit.com/oh-flutter/fluttertpc_dart_sdk` |
| `skia_git` 的 brotli / wuffs | 置 `None`（Skia 镜像已带）或 gitee 镜像 |

```python
"custom_deps": {
    "engine/src/flutter/third_party/skia": None,   # 由 DEPS_ohos 的镜像提供
    "engine/src/third_party/dart": None,           # 用本地 clone
}
```

### 2.2 置空的 flutter_git 依赖

本分支的 `BUILD.gn` 没有引用下面这些依赖，直接置 `None` 可以省掉大量网络等待：

```python
"custom_deps": {
    "engine/src/flutter/third_party/harfbuzz": None,
    "engine/src/flutter/third_party/freetype2": None,
    "engine/src/flutter/third_party/libpng": None,
    "engine/src/flutter/third_party/libjpeg-turbo": None,
    "engine/src/flutter/third_party/rapidjson": None,
    "engine/src/flutter/third_party/glfw": None,
    "engine/src/flutter/third_party/inja": None,
    "engine/src/flutter/third_party/libtess2": None,
    "engine/src/flutter/third_party/sqlite": None,
}
```

> 如果目标分支的 BUILD.gn 真的引用了这些依赖，再换成 gitee 镜像，不要无脑置空。

### 2.3 cipd 依赖

cipd 的 buildtools clang、gn、ninja、emsdk、fuchsia、gradle、openjdk 在 musl aarch64 上
要么不能跑，要么下载极慢。统一置空，改用本机工具：

```python
"custom_deps": {
    "engine/src/buildtools": None,
    "engine/src/third_party/gn": None,
    "engine/src/third_party/ninja": None,
    "engine/src/third_party/emsdk": None,
    "engine/src/third_party/gradle": None,
    "engine/src/third_party/openjdk": None,
}
```

## 三、本机工具链替身

### 3.1 自举 gn

OHOS clang 15 编不了新版 gn 的 C++23 依赖，所以 gn 要单独自举：

```bash
cd "$HOME/gn-src"
python3 build/gen.py
ninja -C out
ln -sf "$HOME/gn-src/out/gn" \
  /path/to/flutter_flutter/engine/src/flutter/third_party/gn/gn
```

### 3.2 harmonybrew ninja

本机用 harmonybrew 的 ninja：

```bash
which ninja
# /home/<user>/.harmonybrew/bin/ninja
ninja --version
# 1.13.2
```

注意 PATH 顺序：**harmonybrew 的 ninja 要排在 depot_tools 之前**，否则可能用到不兼容的版本。

### 3.3 OHOS NDK clang 包装

官方 `buildtools/linux-arm64/clang` 不能用，需要写包装脚本转调 OHOS NDK clang：

```bash
#!/usr/bin/env bash
SDK="${HOS_SDK_HOME:-$HOME/command-line-tools/sdk}/default/openharmony"
exec "$SDK/native/llvm/bin/clang" \
  --target=aarch64-linux-ohos \
  --sysroot="$SDK/native/sysroot" \
  -Wno-float-to-int-overflow \
  "$@"
```

`clang++` 同理。包装脚本放到：

```text
engine/src/buildtools/linux-arm64/clang/bin/clang
engine/src/buildtools/linux-arm64/clang/bin/clang++
```

> `-Wno-float-to-int-overflow` 是给 BiSheng clang 15 的 Impeller 告警用的；不加会在
> `-Werror` 下中断构建。

## 四、宿主工具 strip + 签名

### 4.1 strip

构建期会运行 `impellerc` 等宿主工具。它们链接出来后必须 strip：

```bash
"$LLVM_STRIP" -s impellerc -o impellerc.stripped
```

### 4.2 sign

然后签名：

```bash
"$SIGN_TOOL" sign -inFile impellerc.stripped -outFile impellerc \
  -keyAlias "openharmony software signature" -keyPwd 123456 \
  -keystoreFile "$KEYSTORE" -keystorePwd 123456 \
  -signAlg SHA256withECDSA -selfSign 1 -profileFile "$PROFILE"
chmod +x impellerc
```

建议直接把 strip + sign 写进 clang 包装脚本：链接成功后就地处理，避免忘记。

![codesign 成功的终端日志](/images/ohos-pc/06-sign-terminal.png)

上图是实际签名日志：`add codesign section success` 与 `write code sign data success`，
说明 strip + sign 流程走通。

> 生成物要放在可执行文件系统上。`/tmp` 通常是 noexec，放那里会 `Permission denied`。

## 五、生成 flatbuffers 头

Impeller 的 flatbuffers 头不在 ninja 的依赖图里，首次编译前要显式生成：

```bash
cd engine/src
for mode in ohos_debug_arm64 ohos_profile_arm64 ohos_release_arm64; do
  ninja -C "out/$mode" -j4 $(ninja -C "out/$mode" -t targets all \
    | grep -E '^(clang_arm64/)?gen/flutter/impeller/.*flatbuffers\.h:' \
    | sed 's/:.*//')
done
```

否则会报找不到 `*.flatbuffers.h`。

## 六、三档 HAR 编译

先跑官方 setup：

```bash
cd engine
python3 src/flutter/attachment/scripts/ohos_setup.py
```

它会拷 jsoncpp、skia_ohos 端口文件等。漏跑会报 `Json::Value` 符号缺失。

三档编译：

```bash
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

| 模式 | out 目录 | zip 目录 | 关键文件 |
| --- | --- | --- | --- |
| debug | `ohos_debug_arm64` | `ohos-arm64` | `arm64_v8a_debug.har` |
| profile | `ohos_profile_arm64` | `ohos-arm64-profile` | `arm64_v8a_profile.har` |
| release | `ohos_release_arm64` | `ohos-arm64-release` | `arm64_v8a_release.har` |

### 6.1 并行度与构建卡点

三档构建建议 **串行**，每档 `-j4`。同时跑三档会抢内存与 CPU，反而更容易 OOM 或卡死。

```bash
# 先看目标是否存在
ninja -C out/ohos_debug_arm64 -t targets all | grep flutter_har_zip

# dry-run 看计划
ninja -C out/ohos_debug_arm64 -n flutter/shell/platform/ohos:flutter_har_zip | tail -20
```

常见卡点：

- `bootstrap_compile_platform.exe` 需要 vpython3；
- `embedding_hars` 需要 `hvigorw`、`NODE_HOME` 与 OHOS SDK；
- `flutter_har_zip` 在最后一步，前面所有 har 都成功才会产出 zip。

如果 `build.ninja` 被判定过期，ninja 会先 regen；确保 gn 在 PATH 里，否则会直接失败。

## 七、打包 artifacts.zip

如果 ninja 已经产出 zip，直接校验：

```bash
for f in out/*/zip_archives/ohos-arm64*/artifacts.zip; do
  echo "== $f"
  unzip -t "$f" >/dev/null && echo OK || echo BROKEN
done
```

如果要手工确认内容：

```bash
unzip -l out/ohos_debug_arm64/zip_archives/ohos-arm64/artifacts.zip
```

应包含：

```text
flutter.har
arm64_v8a_debug.har
flutter_embedding_debug.har
LICENSE.flutter_har_zip.md
```

## 八、宿主工件打包

引擎 HAR 之外，宿主工件也要一起发。打包脚本：

```bash
bin/internal/package_ohos_host_tools.sh --tag 3.50.0+ohos-1.3.0
```

产物：

```text
dist/3.50.0+ohos-1.3.0/
├── dart-sdk-linux-arm64.zip
├── dart-sdk-ohos-linux-arm64.zip
├── flutter_tools_aot.signed
├── flutter_tools_aot.stamp
├── gen_snapshot.signed
├── gen_snapshot_profile.signed
└── SHA256SUMS
```

| 工件 | 作用 |
| --- | --- |
| `dart-sdk-linux-arm64.zip` | musl aarch64 Dart SDK |
| `dart-sdk-ohos-linux-arm64.zip` | HAP 构建运行时 |
| `flutter_tools_aot.signed` | 签名工具快照 |
| `gen_snapshot.signed` | release AOT |
| `gen_snapshot_profile.signed` | profile AOT |

![引擎构建完成后应用在鸿蒙 PC 上正常运行](/images/ohos-pc/app-running.png)

三档 HAR 与宿主工件都就绪后，应用才能在鸿蒙 PC 上稳定运行；上图是最终运行效果。

## 九、小结

引擎构建是这次适配里最“重”的一环：

- gclient 依赖要换镜像、置空无关项；
- gn / ninja / clang 都要用本机替身；
- 宿主工具必须 strip + 签名；
- flatbuffers 头要提前生成；
- 三档 HAR 要分别产出并校验。

下一篇进入发版：如何把这 17 个工件正确挂到 Release，并避免上传“成功但不挂载”。

## 本篇踩坑记录

### 1. googlesource 不可达

- **现象**：gclient sync 长时间卡住。
- **原因**：`flutter.googlesource.com` / `skia.googlesource.com` / `dart.googlesource.com` 不可达。
- **解决**：custom_deps 换 GitCode / gitee 镜像，或指向本地 clone。

### 2. chromium/deps/icu 极慢

- **现象**：同步卡在 icu，速度约 1 MB/min。
- **原因**：该依赖被限速。
- **解决**：提前准备目录，或换带宽正常的机器。

### 3. STALL DETECTED

- **现象**：gclient 5 分钟无输出后中止。
- **原因**：某个依赖 fetch 卡住。
- **解决**：重跑会从已完成依赖继续；先把已知卡住的依赖置空。

### 4. freetype/libpng pin 不存在

- **现象**：gitee 镜像找不到 flutter 的 pin，无限重试。
- **原因**：镜像没有对应 commit。
- **解决**：置 `None`，本分支 BUILD.gn 未引用它们。

### 5. GN 24 处 generated input 报错

- **现象**：`gn gen` 报 24 个 generated input 错误。
- **原因**：部分生成文件不在 GN 的输入图里。
- **解决**：这些错误可忽略，`build.ninja` 仍然有效；继续 ninja。

### 6. ninja 自动 regen 找不到 gn

- **现象**：`rebuilding 'build.ninja' failed`。
- **原因**：PATH 里没有真正的 gn。
- **解决**：把 `gn-src/out/gn` 加进 PATH，或确保 `build.ninja.stamp` 最新。

### 7. vpython3 缺失

- **现象**：`vpython3: inaccessible or not found`。
- **原因**：只加了 gn，没有加 vpython shim / depot_tools。
- **解决**：PATH 加 `.fakebin` 与 depot_tools，并保证 ninja 来自 harmonybrew。

### 8. WriteCodeSignBlock 错误

- **现象**：签名时报 `WriteCodeSignBlock`。
- **原因**：没有先 `llvm-strip -s`。
- **解决**：strip 后再签名。

### 9. /tmp 不可执行

- **现象**：签名后的工具 `Permission denied`。
- **原因**：`/tmp` 是 noexec。
- **解决**：放到 `bin/cache/ohos-host-tools` 等可执行目录。

### 10. Json::Value 符号缺失

- **现象**：链接时报 `Json::Value` 未定义。
- **原因**：漏跑 `ohos_setup.py`。
- **解决**：在 `engine/` 目录下执行 `python3 src/flutter/attachment/scripts/ohos_setup.py`。

## 相关资源

- [开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)
- [Flutter OHOS 仓库](https://atomgit.com/oh-flutter/flutter_flutter)
- [Flutter OHOS Releases](https://atomgit.com/oh-flutter/flutter_flutter/releases)
- [HarmonyOS PC 开发指南](https://atomgit.com/oh-flutter/flutter_flutter/blob/oh-3.50-dev/docs/ohos-pc-development.md)
- [gclient 文档](https://github.com/flutter/flutter/wiki/Setting-up-the-Engine-development-environment)
- [GN 官方文档](https://github.com/flutter/engine)
- [Ninja 官方文档](https://ninja-build.org/manual.html)
- [fluttertpc_dart_sdk](https://atomgit.com/oh-flutter/fluttertpc_dart_sdk)
- 上一篇：[Impeller 黑屏根因与修复](/2026/11/18/ohos-pc-flutter-05/)
- 下一篇：[版本发布、工件上传与 PR 流程](/2026/11/18/ohos-pc-flutter-07/)

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！
