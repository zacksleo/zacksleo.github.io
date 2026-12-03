---
title: 在鸿蒙PC上进行Flutter开发：profile / release 构建与 AOT 白屏修复
date: 2026-11-18 08:28:00
tags: [HarmonyOS, Flutter, 在鸿蒙PC上进行Flutter开发]
categories: [鸿蒙, Flutter, 在鸿蒙PC上进行Flutter开发]
author: 少湖
cover: https://blog.shaohushuo.com/images/flutter-ohos.jpg
permalink: /2026/11/18/ohos-pc-flutter-04/
---

## 前言

欢迎加入[开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)。

debug 模式跑通之后，下一步通常是：

```bash
flutter build hap --release
```

然后安装、启动，得到一个**纯白窗口**。

这不是 UI 写错了，也不是资源没打进去，而是 AOT 快照和引擎 VM 不匹配。这个问题在鸿蒙 PC
上尤其典型，因为宿主工具链需要重新构建一套 **ohos 目标 + 压缩指针 + 签名** 的
`gen_snapshot`。

这一篇会把 profile / release 的 AOT 链路拆开：gen_snapshot 从哪来、快照头应该长什么样、
白屏的三种典型日志分别意味着什么，以及如何一步步验证修好了。

## 一、AOT 构建与 debug 的差异

| 维度 | debug | profile | release |
| --- | --- | --- | --- |
| Dart 执行方式 | JIT kernel | AOT | AOT |
| 热重载 | 支持 | 不支持 | 不支持 |
| 快照生成 | frontend_server | gen_snapshot | gen_snapshot |
| 调试能力 | 完整 | 部分 | 无 |
| 体积 | 大 | 中 | 小 |
| 典型问题 | 插件/安装 | 快照/VM service | 白屏/崩溃 |

debug 的 kernel 由 `frontend_server` 生成，引擎直接加载；profile / release 则需要
`gen_snapshot` 把 Dart 代码编译成机器码，再由引擎的 VM 加载。

> 关键差异：**debug 不经过 gen_snapshot**，所以“debug 能跑”不代表 release 的 AOT 链路
> 是通的。

## 二、gen_snapshot 从哪来

### 2.1 官方 glibc 版为什么不能用

Flutter 官方发布的 `gen_snapshot` 是 glibc 版。HarmonyOS 内核没有 glibc 动态加载器，
且拒绝对文件映射执行 `mprotect(PROT_EXEC)`，所以官方二进制在鸿蒙 PC 上**根本无法执行**。

更麻烦的是，即使你能找到一个能跑的 `gen_snapshot`，它默认的目标 OS 是 `linux`，产出的
快照 target OS 不对，引擎加载后仍然白屏。

正确做法是从与引擎同一 Dart revision 的 `fluttertpc_dart_sdk` 交叉编译：

```bash
# 以 release 档为例
gn gen out/ohos_release --args='
  target_os="ohos" target_cpu="arm64"
  is_debug=false is_release=true is_clang=true
  use_custom_libcxx=false
  dart_runtime_mode="release"
  dart_use_compressed_pointers=true'

ninja -C out/ohos_release -j4 gen_snapshot
# 产物：out/ohos_release/gen_snapshot
```

### 2.2 product 与 profile 两档

profile 与 release 需要两个不同的 `gen_snapshot`：

| 编译器 | `dart_runtime_mode` | 宏 | 产物 | 用于 |
| --- | --- | --- | --- | --- |
| product | `release` | `PRODUCT` | `gen_snapshot` | release |
| non-product | `profile` | 无 `PRODUCT` | `gen_snapshot_profile` | profile |

为什么不能共用？因为 profile 引擎的 VM feature string 是 `release ...`，而 product 快照
要求 VM 是 `product ...`，加载时会报：

```text
snapshot requires 'product ...' but the VM has 'release ...'
```

所以 profile 必须用不带 `PRODUCT` 的编译器重新生成快照。

## 三、压缩指针与快照头

### 3.1 快照头结构

AOT 快照的前 1KB 里有一段可读的 feature string，例如：

```text
b75442a7... product ... arm64 ohos compressed-pointers
```

它至少包含四个信息：

1. 哈希；
2. `product` / `release`；
3. 目标架构 `arm64`；
4. 目标 OS `ohos`；
5. 是否启用压缩指针 `compressed-pointers`。

### 3.2 compressed-pointers

引擎的 `libflutter.so` 是用 `dart_use_compressed_pointers=true` 构建的。如果
`gen_snapshot` 没带这个参数，快照头会不一致，启动时报：

```text
Snapshot not compatible with the current VM configuration ...
compressed-pointers
```

因此两档 `gen_snapshot` 都必须显式打开：

```bash
dart_use_compressed_pointers=true
```

> 这不是“可选优化”，而是 **必须与引擎一致** 的编译条件。

## 四、artifacts.dart 的宿主分支

Flutter 默认会去 `ohos-arm64-*/linux-arm64/gen_snapshot` 找 AOT 编译器。但在 HarmonyOS
宿主上，这个路径不存在，也不应该存在。`artifacts.dart` 增加了宿主分支：

```dart
// 伪代码：宿主为 HarmonyOS 时，按构建模式选择本地 gen_snapshot
String? _hostGenSnapshotPath(BuildMode mode) {
  if (!isHarmonyOSHost) {
    return null;
  }
  final String name =
      mode == BuildMode.profile ? 'gen_snapshot_profile' : 'gen_snapshot';
  return 'bin/cache/ohos-host-tools/$name';
}
```

这样 profile / release 会分别解析到：

```text
bin/cache/ohos-host-tools/gen_snapshot_profile
bin/cache/ohos-host-tools/gen_snapshot
```

两个文件都由引导脚本自动下载或本地重建。

## 五、profile / release 的 vmservice kernel

debug 模式下，VM service 的 kernel 通过 JIT `frontend_server` 生成。但 profile / release
的 VM service isolate 快照无法被 mmap 执行，不能走 JIT。

解决方法是给 `flutter_frontend_server.gni` 增加 HarmonyOS 宿主分支，改用：

```text
dartaotruntime + bin/snapshots/frontend_server_aot.dart.snapshot
```

同时确保 `engine/src/flutter/.dart_tool/package_config.json` 已由 `dart pub get` 生成，
否则 AOT frontend server 找不到包。

> 这是 profile / release 构建里最隐蔽的一类问题：日志只显示 vmservice 相关失败，
> 不会直接告诉你“用了 JIT frontend server”。

## 六、tree-shaking 降级

release / profile 默认开启 `--tree-shake-icons`，依赖 `const_finder`。宿主的
`const_finder` 与 3.50 kernel 的 SDK hash 可能不兼容。

早期版本需要手动关闭：

```bash
flutter build hap --release --no-tree-shake-icons
```

`3.50.0+ohos-1.3.0` 已改为自动跳过：

```text
OHOS: const_finder is not available; skipping icon tree-shaking.
```

代价是保留完整图标字体，包体增加约 1–2 MB。

## 七、白屏的三种典型日志

### 7.1 Snapshot not compatible

```text
Snapshot not compatible with the current VM configuration ...
compressed-pointers
```

原因：`gen_snapshot` 与引擎的压缩指针配置不一致。
解决：两档都加 `dart_use_compressed_pointers=true`，重新生成。

### 7.2 product vs release

```text
snapshot requires 'product ...' but the VM has 'release ...'
```

原因：profile 用了 product 编译器。
解决：profile 用 `gen_snapshot_profile`（不带 `PRODUCT`）。

### 7.3 CreateRootIsolate failed

```text
CreateRootIsolate failed
```

原因：快照 target OS 不是 ohos，或 kernel 版本不匹配。
解决：确认 `gen_snapshot` 是 `target_os="ohos"` 构建，且 Dart revision 与引擎一致。

| 日志 | 根因 | 修复 |
| --- | --- | --- |
| `Snapshot not compatible ... compressed-pointers` | 压缩指针不一致 | 加 `dart_use_compressed_pointers=true` |
| `snapshot requires 'product' but VM has 'release'` | profile 用了 product | 用 `gen_snapshot_profile` |
| `CreateRootIsolate failed` | 目标 OS / kernel 不匹配 | 用 ohos 目标与同 revision Dart |
| 白屏但无报错 | 只替换了 flutter.har | 替换 `arm64_v8a_<mode>.har` |

## 八、验证快照头与启动

先构建：

```bash
flutter build hap --profile
flutter build hap --release
```

解包 HAP，检查 `libapp.so` 的快照头：

```bash
mkdir -p /tmp/hapcheck
unzip -o build/ohos/hap/entry-default-signed.hap -d /tmp/hapcheck
head -c 1024 /tmp/hapcheck/libs/arm64-v8a/libapp.so | strings | head -20
```

期望看到：

```text
b75442a7... product ... arm64 ohos compressed-pointers
```

profile 应该是 `release` 前缀：

```text
b75442a7... release ... arm64 ohos compressed-pointers
```

安装并启动后看日志：

```bash
hdc shell "hilog -r"
hdc shell "aa start -a EntryAbility -b $BUNDLE"
sleep 8
hdc shell "hilog -x" | grep -E "Snapshot not compatible|CreateRootIsolate failed|first-frame" | tail -20
```

期望：没有前两类错误，并且能看到 `first-frame fired`。

![release 构建在鸿蒙 PC 上正常渲染](/images/ohos-pc/app-running.png)

上图是应用在鸿蒙 PC 上正常渲染的窗口；release 修好后应该与 debug 的视觉表现一致。

## 九、AOT 工具链的构建与签名

如果你需要从源码重建两个 `gen_snapshot`，可以按下面的顺序执行。先准备 SDK 与签名工具：

```bash
export HOS_SDK_HOME="$HOME/command-line-tools/sdk"
export SIGN_TOOL="$HOS_SDK_HOME/default/openharmony/toolchains/lib/binary-sign-tool"
export LLVM_STRIP="$HOS_SDK_HOME/default/openharmony/native/llvm/bin/llvm-strip"
export KEYSTORE="$HOS_SDK_HOME/default/openharmony/toolchains/lib/OpenHarmony.p12"
export PROFILE="$HOS_SDK_HOME/default/openharmony/toolchains/lib/SgnedReleaseProfileTemplate.p7b"
```

release 档：

```bash
gn gen out/ohos_release --args='
  target_os="ohos" target_cpu="arm64"
  is_debug=false is_release=true is_clang=true
  use_custom_libcxx=false
  dart_runtime_mode="release"
  dart_use_compressed_pointers=true'
ninja -C out/ohos_release -j4 gen_snapshot
```

profile 档只改一个参数：

```bash
gn gen out/ohos_profile --args='
  target_os="ohos" target_cpu="arm64"
  is_debug=false is_clang=true
  use_custom_libcxx=false
  dart_runtime_mode="profile"
  dart_use_compressed_pointers=true'
ninja -C out/ohos_profile -j4 gen_snapshot
```

签名并安装到宿主目录：

```bash
for pair in "ohos_release/gen_snapshot:gen_snapshot"             "ohos_profile/gen_snapshot:gen_snapshot_profile"; do
  src="${pair%%:*}"; dst="${pair##*:}"
  "$LLVM_STRIP" -s "$src" -o "/tmp/$dst"
  "$SIGN_TOOL" sign -inFile "/tmp/$dst" -outFile "bin/cache/ohos-host-tools/$dst"     -keyAlias "openharmony software signature" -keyPwd 123456     -keystoreFile "$KEYSTORE" -keystorePwd 123456     -signAlg SHA256withECDSA -selfSign 1 -profileFile "$PROFILE"
  chmod +x "bin/cache/ohos-host-tools/$dst"
done
```

| 产物 | 目标 | 使用场景 |
| --- | --- | --- |
| `gen_snapshot` | ohos arm64 | release |
| `gen_snapshot_profile` | ohos arm64 | profile |
| `frontend_server_aot.dart.snapshot` | host musl | kernel / vmservice |
| `flutter_tools_aot.signed` | host musl | 工具快照 |

> 所有宿主工具都要 `llvm-strip -s` 后签名；否则内核会拒绝执行，表现为
> `Permission denied` 或直接无法加载。

### 9.1 自检命令

```bash
for f in bin/cache/ohos-host-tools/gen_snapshot          bin/cache/ohos-host-tools/gen_snapshot_profile; do
  echo "== $f"
  "$f" --version
done
```

两个都能打印版本号，才说明签名与架构都没问题。

### 9.2 常见失败

- `binary-sign-tool: command not found`：`HOS_SDK_HOME` 指向的层级不对；
- `WriteCodeSignBlock`：忘记先 `llvm-strip -s`；
- `Permission denied`：输出目录在 noexec 文件系统（例如 `/tmp`）；
- `--version` 无输出：架构不对，或动态加载器与 HarmonyOS 不匹配。

> 建议把宿主工具放在 Flutter 仓库的 `bin/cache/ohos-host-tools` 下，不要放 `/tmp`。
> 这个目录既稳定又可执行，后续 bootstrap 也能直接复用。

## 十、小结

profile / release 的关键不在 Flutter 代码，而在宿主 AOT 工具链：

- 官方 glibc `gen_snapshot` 在鸿蒙 PC 上不可用；
- 必须用 `target_os="ohos"` + `compressed-pointers` 重新构建；
- profile 与 release 需要两个不同的编译器；
- 快照头是判断“配套不配套”的最快依据；
- 白屏通常不是 UI 问题，而是快照与 VM 的配置不一致。

下一篇进入 Impeller：另一类“能启动但黑屏”的问题。

## 本篇踩坑记录

### 1. release 白屏

- **现象**：HAP 安装成功、进程也在，但窗口纯白。
- **原因**：`gen_snapshot` 产出的是 linux 目标，引擎加载后无法正常渲染。
- **解决**：用 `target_os="ohos"` 的 `gen_snapshot` 重新生成快照。

### 2. compressed-pointers 不匹配

- **现象**：`Snapshot not compatible ... compressed-pointers`。
- **原因**：`gen_snapshot` 未开启压缩指针。
- **解决**：加 `dart_use_compressed_pointers=true`，与引擎保持一致。

### 3. profile 用错编译器

- **现象**：`snapshot requires 'product ...' but the VM has 'release ...'`。
- **原因**：profile 使用了 product 版 `gen_snapshot`。
- **解决**：profile 用 `gen_snapshot_profile`。

### 4. vmservice kernel 走了 JIT

- **现象**：profile / release 构建在 vmservice 阶段失败。
- **原因**：VM service isolate 快照无法 mmap，不能走 JIT frontend server。
- **解决**：改用 `dartaotruntime` + `frontend_server_aot`。

### 5. 覆盖签名 AOT 失败

- **现象**：`Unable to write file: *.aot`。
- **原因**：已存在的签名 AOT 快照不能被 AOT writer 覆盖。
- **解决**：先写临时文件、strip + 签名，再原子替换。

### 6. tree-shaking 失败

- **现象**：`--tree-shake-icons` 报 `const_finder` 错误。
- **原因**：const_finder 与 kernel SDK hash 不兼容。
- **解决**：升级到 1.3.0（自动跳过）或临时关闭。

### 7. 只替换 flutter.har

- **现象**：改了引擎但行为没变。
- **原因**：应用实际加载 `arm64_v8a_<mode>.har`。
- **解决**：同步替换 `flutter.har` 与 `arm64_v8a_<mode>.har`。

## 相关资源

- [开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)
- [Flutter OHOS 仓库](https://atomgit.com/oh-flutter/flutter_flutter)
- [Flutter OHOS Releases](https://atomgit.com/oh-flutter/flutter_flutter/releases)
- [HarmonyOS PC 开发指南](https://atomgit.com/oh-flutter/flutter_flutter/blob/oh-3.50-dev/docs/ohos-pc-development.md)
- [Flutter AOT 文档](https://docs.flutter.dev/perf/app-size)
- [Dart 快照文档](https://dart.dev/tools/dart-compile)
- [bm 工具文档](https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/bm-tool.md)
- 上一篇：[HAP 构建、签名、安装与日常开发](/2026/11/18/ohos-pc-flutter-03/)
- 下一篇：[Impeller 黑屏根因与修复](/2026/11/18/ohos-pc-flutter-05/)

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！
