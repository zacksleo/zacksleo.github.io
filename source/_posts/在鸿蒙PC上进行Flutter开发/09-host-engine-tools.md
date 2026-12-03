---
title: 在鸿蒙PC上进行Flutter开发：flutter test、图标裁剪与 shader 预编译修复
date: 2026-11-18 09:03:00
tags: [HarmonyOS, Flutter, 在鸿蒙PC上进行Flutter开发]
categories: [鸿蒙, Flutter, 在鸿蒙PC上进行Flutter开发]
author: 少湖
cover: https://blog.shaohushuo.com/images/flutter-ohos.jpg
permalink: /2026/11/18/ohos-pc-flutter-09/
---

## 前言

欢迎加入[开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)。

这是《在鸿蒙PC上进行Flutter开发》系列的第 09 篇。

前八篇结束时，`3.50.0+ohos-1.3.0` 还留着三条“已知限制”：`flutter test` 不可用、图标
tree-shaking 被跳过、shader 不预编译。它们看起来是三个独立缺陷，实际只有一个根因——
**官方随引擎发布的 `linux-arm64` 宿主工件是 glibc 产物，鸿蒙内核对文件映射拒绝
`PROT_EXEC`，签名也救不回来**。

`3.50.0+ohos-1.3.1` 是一个**纯宿主补丁批次**：引擎、Dart、`engine.version` 全部没变，
只新增了一个宿主引擎工具包，外加三处 `flutter_tools` 的接入改动。这一篇把它完整拆开：

- 为什么 glibc 工件跑不起来，以及为什么“签名”不是答案；
- 如何从本分支引擎源码以 `target_os="ohos"` 构建 `flutter_tester`；
- `flutter test` 的 `icudtl.dat` 与 `frontend_server` 两个隐蔽依赖；
- 图标 tree-shaking 为什么必须先修 `const_finder` 的“遗骸”；
- 宿主工具包如何自动下载、校验、安全解包、失败降级；
- 纯宿主批次怎么只发 7 个附件，以及 `+` 在 `gc` 里的两种写法。

> 这一篇偏维护者视角。如果你只想用 SDK，直接跳到第五节与第八节看命令即可。

## 一、1.3.0 留下的三条“已知限制”

### 1.1 限制清单

`3.50.0+ohos-1.3.0` 的发版说明里，“已知限制”是这样写的：

```text
- **`flutter test` 不可用**：`flutter_tester` 是 glibc 工件，本内核无法加载。
- **图标 tree-shaking 自动跳过**：宿主没有 `const_finder.dart.snapshot`，
  `--tree-shake-icons`（release/profile 默认开启）会被 `IconTreeShaker` 跳过并只保留
  完整图标字体，HAP 体积大 1~2 MB，不影响功能。
- **shader 不预编译**：`impellerc` 无法执行时 `ShaderCompiler` 会打印警告并以源码
  形式打包 shader，不影响 HAP 构建与启动。
```

三条限制的共同点是“**不影响启动，只影响产物质量或测试能力**”，所以 1.3.0 选择先发版、
后修复。但对日常开发来说，这三条都很痛：

1. 没有 `flutter test`，等于没有单元测试与 Widget 测试，CI 也没法跑；
2. 没有图标裁剪，release HAP 里塞着完整图标字体，白白多出 1~2 MB；
3. 没有 shader 预编译，`.frag` 以源码打包，首次渲染多一次运行时编译。

### 1.2 一个共同根因

三条限制的根因是同一条，来自发版说明的版本概述：

> 根因只有一条：官方 `linux-arm64` 宿主工件（`flutter_tester` / `impellerc` /
> `font-subset`）是 glibc 产物，HarmonyOS 内核对文件映射拒绝 `mprotect(PROT_EXEC)`，
> 签名也救不回来。

也就是说，问题不在 Flutter 代码，而在**二进制本身是在哪个 libc 与哪个内核 ABI 下链接的**。
本系列第 02 篇解决过 `flutter_tools` 的同类问题（musl Dart SDK + AOT 快照），第 04 篇解决过
`gen_snapshot`，这一篇要解决的是最后三个宿主工具。

| 工具 | 用途 | 1.3.0 状态 | 1.3.1 状态 |
| --- | --- | --- | --- |
| `flutter_tester` | `flutter test` 的宿主测试运行时 | glibc，无法加载 | OHOS 版，可用 |
| `impellerc` | 把 `.frag` 编译成 IPLR | glibc，无法执行 | OHOS 版，可用 |
| `font-subset` | 裁剪图标字体子集 | 缺失 | OHOS 版，可用 |
| `shader_lib` | impellerc 的着色器库 | 缺失 | OHOS 版，随包分发 |

## 二、glibc 工件为什么在鸿蒙上跑不起来

### 2.1 加载链路

Flutter 把宿主引擎工件放在一个名字带历史包袱的目录里：

```text
bin/cache/artifacts/engine/linux-arm64/
├── flutter_tester
├── impellerc
├── font-subset
├── shader_lib/
└── icudtl.dat
```

注意目录名叫 `linux-arm64`，但在鸿蒙 PC 上它承载的应该是 **musl/aarch64** 产物。目录名只是
`artifacts.dart` 里的查找约定，并不代表 ABI。官方下载下来的那份是 glibc 链接的，进程启动时
内核需要把可执行段映射为可执行，而本内核拒绝在**文件映射**上追加 `PROT_EXEC`。

于是现象就很有迷惑性：

1. 文件存在、权限 `0755`、`file` 看起来是正常的 aarch64 ELF；
2. 直接执行却失败，且错误不是“找不到”，而是加载阶段被拒；
3. `flutter test` 只报测试运行时无法启动，不会告诉你内核策略。

### 2.2 签名救不了执行权限

一个常见误区是“补个签名就好了”。签名解决的是**完整性校验**：内核/加载器确认这个二进制
来自可信构建、未被篡改。它不改变内存映射的权限策略。

所以在鸿蒙上必须做两件事，缺一不可：

1. 用 **OHOS 目标**（`target_os="ohos"`，musl）重新链接，让产物本身就是这个 ABI 的；
2. 补 `.codesign` 段并自签名，让内核愿意执行它。

`impellerc` 由目标工具链直接带签名段；`flutter_tester` 与 `font-subset` 的链接产物**没有**
`.codesign` 段，必须手动 `llvm-strip -s` + `binary-sign-tool` 补签。

> 这一点在第 06 篇构建 AOT 快照时就踩过：不 `strip` 直接签名，`WriteCodeSignBlock` 会报错。

## 三、总体设计：一个宿主引擎工具包

### 3.1 7 个附件、11 个引擎附件不动

1.3.1 的发布形态是“纯宿主批次”。上游基线 `3.50.0`、`engine.version`（`371f77202a`）与
Dart `3.14.0` 与 1.3.0 完全相同，因此**11 个引擎附件继续沿用 1.3.0 的 Release**，
`bin/internal/dart-sdk-url.ohos` 不改；新 Release 只放 7 个宿主工件：

| 文件 | 说明 |
| --- | --- |
| `dart-sdk-linux-arm64.zip` | 宿主用 musl/aarch64 Dart SDK |
| `dart-sdk-ohos-linux-arm64.zip` | HAP 构建用 `dartaotruntime` + `frontend_server` |
| `flutter_tools_aot.signed` | 按本 tag commit 重建并自签名的 `flutter_tools` 快照 |
| `flutter_tools_aot.stamp` | `<commit>:<FLUTTER_TOOL_ARGS>`，下载端据此校验 |
| `gen_snapshot.signed` | product 版宿主 AOT 编译器 |
| `gen_snapshot_profile.signed` | 非 product 版宿主 AOT 编译器 |
| `ohos-host-artifacts-linux-arm64.zip` | **本篇主角**：tester / shader / 图标裁剪工具包 |

好处很直接：不用重传几百 MB 的三档 HAR 与 patched_sdk，上传和下载都只剩宿主工件这一份，
发版只改 7 个文件。

### 3.2 包内布局

zip 的顶层目录**必须**是 `linux-arm64/`，因为它会被直接解包进
`bin/cache/artifacts/engine/`：

```text
ohos-host-artifacts-linux-arm64.zip
└── linux-arm64/
    ├── flutter_tester
    ├── impellerc
    ├── font-subset
    ├── shader_lib/
    ├── icudtl.dat
    └── LICENSE.*.md
```

打包脚本里对应这一段：

```sh
HOST_ENGINE="$CACHE/artifacts/engine/linux-arm64"
STAGE="$(mktemp -d)"
mkdir -p "$STAGE/linux-arm64"
cp -f "$HOST_ENGINE/flutter_tester" "$HOST_ENGINE/impellerc" \
  "$HOST_ENGINE/icudtl.dat" "$STAGE/linux-arm64/"
cp -f "$HOST_ENGINE/font-subset" "$STAGE/linux-arm64/" 2>/dev/null || true
cp -R "$HOST_ENGINE/shader_lib" "$STAGE/linux-arm64/"
(cd "$STAGE" && zip -qry "$OUT_DIR/ohos-host-artifacts-linux-arm64.zip" linux-arm64)
```

## 四、构建 flutter_tester

### 4.1 为什么必须来自 debug/JIT 目录

这是本批次最容易翻车的一点。`flutter_tester` 需要把 VM 快照**静态链接**进可执行文件，
而引擎里这个行为受宏控制：

```text
DART_SNAPSHOT_STATIC_LINK 只在
(WIN || ANDROID || OHOS) && FLUTTER_JIT_RUNTIME 时成立
```

`out/ohos_release_arm64` 不带 `FLUTTER_JIT_RUNTIME`，在那里编出来的 tester 没有 VM 快照，
启动直接报 `VM snapshot invalid`。**必须取 `out/ohos_debug_arm64`。**

### 4.2 构建命令

在完整引擎工作区（已 `gclient sync`、`./ohos config compile har` 至少跑过一次）里：

```sh
cd oh-eng/engine/src

# 构建期脚本走 vpython3；本机没有 vpython3 时给个替身
mkdir -p /tmp/hostbin
printf '#!/bin/sh\nexec python3 "$@"\n' > /tmp/hostbin/vpython3
chmod +x /tmp/hostbin/vpython3

# tester 必须来自 debug/JIT 目录
PATH=/tmp/hostbin:$PATH ninja -C out/ohos_debug_arm64 flutter_tester

# impellerc / font-subset 与 HAP 同档（release）即可
PATH=/tmp/hostbin:$PATH ninja -C out/ohos_release_arm64 impellerc font-subset
```

产物位置：

```text
out/ohos_debug_arm64/clang_arm64/flutter_tester
out/ohos_release_arm64/clang_arm64/impellerc
out/ohos_release_arm64/clang_arm64/font-subset
out/ohos_release_arm64/clang_arm64/shader_lib/
```

ICU 数据用 desktop 那份（`flutter/third_party/icu/flutter_desktop/icudtl.dat`，1.8 MB）；
`flutter/` 下的 864 KB 版本也可以用。

### 4.3 strip 与自签名

`flutter_tester` 与 `font-subset` 链接出来没有 `.codesign` 段，直接拷过去会被内核拒绝：

```sh
LLVM="$HOS_SDK/native/llvm/bin/llvm-strip"
SIGN="$HOS_SDK/toolchains/lib/binary-sign-tool"
DEST="/path/to/flutter_flutter/bin/cache/artifacts/engine/linux-arm64"

strip_sign () {
  "$LLVM" -s "$1"
  "$SIGN" sign -inFile "$1" -outFile "$DEST/$2" \
    -keyAlias "openharmony software signature" -keyPwd 123456 \
    -keystoreFile "$HOS_SDK/toolchains/lib/OpenHarmony.p12" -keystorePwd 123456 \
    -signAlg SHA256withECDSA -selfSign 1 \
    -profileFile "$HOS_SDK/toolchains/lib/SgnedReleaseProfileTemplate.p7b"
}

# 注意：tester 来自 debug 目录，font-subset 来自 release 目录
strip_sign out/ohos_debug_arm64/clang_arm64/flutter_tester flutter_tester
strip_sign out/ohos_release_arm64/clang_arm64/font-subset font-subset
```

`impellerc` 自带签名段，直接 `cp` 即可。三个工具都要在**可执行目录**里验证，
`/tmp` 是 `noexec`：

```sh
"$DEST/flutter_tester" --help   # 退出码 0
"$DEST/impellerc" --help        # 退出码 0
"$DEST/font-subset"             # 不接参数时打印用法
```

> 签名用的是 SDK 自带的 `OpenHarmony.p12`（口令公开 `123456`），只满足“内核允许执行”，
> 不是发布签名，不要混用应用签名材料。

## 五、让 flutter test 真正跑通

### 5.1 icudtl.dat 的绝对路径

`flutter_tester` 默认按“可执行文件所在目录”解析裸 `icudtl.dat`，这条路径依赖 `/proc`
自省，在本机不可靠。所以 `commands/test.dart` 在鸿蒙宿主上显式传入绝对路径：

```dart
// OHOS: flutter_tester resolves a bare `icudtl.dat` relative to its
// own executable directory through /proc; that lookup does not work
// on HarmonyOS. Pass the engine artifact path explicitly instead of
// relying on the shell's working directory.
icudtlPath: _toolContext.platform.operatingSystemVersion.contains('HongMeng')
    ? _toolContext.artifacts.getArtifactPath(Artifact.icuData)
    : null,
```

这里用 `operatingSystemVersion.contains('HongMeng')` 而不是 `platform.isOhos`，是因为在
`flutter_tools` 里 `platform` 表示**目标平台**，与“宿主是不是鸿蒙”不是一回事。判断宿主
请用版本串（`artifacts.dart` 里的 `_isHarmonyOSHost` 也是同一个判断）。

### 5.2 frontend_server 与 dartaotruntime

`flutter test` 会把测试代码编译成 **tester 目标**的 kernel，这一步需要
`frontend_server`。而宿主用的 stock musl `dart-sdk` 里**根本没有** frontend_server 快照。
`artifacts.dart` 的修法是把这两个工件在鸿蒙宿主上指向 `dart-sdk-ohos`：

```dart
case Artifact.frontendServerSnapshotForEngineDartSdk:
  // The frontend_server must be built from this branch's Dart
  // (kernel version and OHOS target support). On a HarmonyOS host the
  // stock musl dart-sdk carries no frontend_server snapshot at all, so
  // `flutter test` (which compiles for TargetPlatform.tester) has to
  // reuse the one shipped in dart-sdk-ohos.
  if (platform.isOhos || _isHarmonyOSHost) {
    return _fileSystem.path.join(
      _cache.getCacheDir('dart-sdk-ohos').path,
      'bin', 'snapshots', artifact.getFileName(_platform),
    );
  }
  // ...
case Artifact.engineDartAotRuntime:
  // Keep the loader paired with the frontend_server snapshot above.
  if (platform.isOhos || _isHarmonyOSHost) {
    return _fileSystem.path.join(
      _cache.getCacheDir('dart-sdk-ohos').path,
      'bin', artifact.getFileName(_platform),
    );
  }
```

`_isHarmonyOSHost` 的定义很短：

```dart
bool get _isHarmonyOSHost => _platform.operatingSystemVersion.contains('HongMeng');
```

> 为什么 AOT runtime 也要一起改？kernel 版本必须与加载它的 runtime 配套。只换
> `frontend_server` 不换 `dartaotruntime`，会得到 kernel 版本不匹配的错误。

### 5.3 验证

用一个模板工程，`test/widget_test.dart` 加一条宿主平台断言：

```dart
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('runs on the HarmonyOS host', () {
    expect(Platform.operatingSystem, 'ohos');
    expect(Platform.isOhos, isTrue);
  });
}
```

执行：

```bash
flutter test
# +2: All tests passed!
```

模板工程 2 个用例全部通过，其中包含 `Platform.isOhos == true`。这条断言能过，说明 tester
确实是用 OHOS 目标构建的，而不是“碰巧能跑”。

## 六、恢复图标 tree-shaking

### 6.1 const_finder 已经不存在了

1.3.0 的判断逻辑是“宿主有没有 `const_finder.dart.snapshot`”，没有就打印警告并跳过裁剪。
但 Flutter 3.50 **已经删除了 `const_finder`**，功能并入了 frontend_server 的 `record_use`
（上游 `b33c101a402` / `88b41031482`）。

本分支合并时 `icon_tree_shaker.dart` 回退成了旧实现，于是出现一个很隐蔽的组合：

1. 旧的实现去找 `const_finder`；
2. 引擎 3.50 不再产出 `const_finder`；
3. 于是永远“不可用”，永远静默跳过。

也就是说，**即使你补了 OHOS 版 `const_finder`，方向也是错的**。

### 6.2 改回 record_use

修法是回到上游实现：输入从“`app.dill` + `const_finder` 可执行文件”换成构建目录里的
`recorded_uses.json`：

```dart
static const inputs = <Source>[
  Source.pattern(
    '{FLUTTER_ROOT}/packages/flutter_tools/lib/src/build_system/targets/icon_tree_shaker.dart',
  ),
  Source.pattern('{BUILD_DIR}/recorded_uses.json'),
  Source.artifact(Artifact.fontSubset),
];
```

读取时兼容三种目标：

```dart
final candidates = <String>[
  'recorded_uses.json',
  'recorded_uses_js.json',
  'recorded_uses_wasm.json',
];
```

同时给 `MaterialIcons` / `CupertinoIcons` 保留单个兜底码点，避免“引用了 IconData 但字体
没进 pubspec”时整段失败：

```dart
final int? fallbackCodePoint = _kKnownIconFontFallbackCodePoints[key];
final List<int>? codePoints =
    iconData[key] ?? (fallbackCodePoint != null ? <int>[fallbackCodePoint] : null);
```

### 6.3 font-subset

`record_use` 只负责“算出用了哪些码点”，真正裁字体的是 `font-subset`。这个工具同样来自
宿主引擎工具包，所以这一节的修复是“代码改回上游 + 补一个 OHOS 版二进制”的组合。

验证结果很直观：

| 项目 | 裁剪前 | 裁剪后 |
| --- | --- | --- |
| `MaterialIcons-Regular.otf` | 完整图标字体（HAP 多 1~2 MB） | 1368 字节 |
| `FontManifest.json` | 列出全部字体 | 只含实际使用的字体 |
| 回归用例 | — | `icon_tree_shaker_test.dart` 25 个通过 |

> `FontManifest.json` 的结构没有变化，仍然是 `family` + `fonts[].asset` 的数组，只是条目变少。

## 七、恢复 shader 预编译

### 7.1 impellerc 与 shader_lib

`ShaderCompiler` 的行为是“能找到 `impellerc` 就预编译，找不到就打印警告并按源码打包”。
1.3.0 属于后者。1.3.1 把 `impellerc` 与它依赖的 `shader_lib/` 一起放进工具包，于是：

```yaml
flutter:
  shaders:
    - shaders/test.frag
```

构建时 `.frag` 直接被编译成 IPLR 二进制，而不是以源码形式塞进 assets。

### 7.2 验证

```bash
flutter build hap --release --no-codesign
# shaders/test.frag -> IPLR (2168 字节)
```

| 验证项 | 结果 |
| --- | --- |
| `impellerc --help` | 退出码 0 |
| `shaders/test.frag` | 产出 IPLR 二进制，2168 字节 |
| 含 `runtime_effect.glsl` 的 shader | 可独立编译通过 |
| HAP 构建 | 成功，22.6 MB |

> shader 预编译失败不会让构建失败，只会回退到源码打包。所以升级后请**看日志**确认，
> 不要只看“构建成功”。

## 八、自动分发：清单、解包与降级

### 8.1 清单文件

`bin/internal/host-tools-url.ohos` 是“文件名:URL”的清单，1.3.1 新增一行：

```text
ohos-host-artifacts-linux-arm64.zip:https://atomgit.com/oh-flutter/flutter_flutter/releases/download/3.50.0+ohos-1.3.1/ohos-host-artifacts-linux-arm64.zip
```

读取函数很短，用 `awk` 按前缀匹配：

```sh
function _ohos_host_tool_url () {
  local url_file="$FLUTTER_ROOT/bin/internal/host-tools-url.ohos"
  if [[ ! -f "$url_file" ]]; then
    return 0
  fi
  awk -v key="$1:" 'index($0, key) == 1 { sub(/^[^:]*:/, ""); print; exit }' "$url_file"
}
```

### 8.2 安全解包

`shared.sh` 里的 `_ohos_ensure_host_artifacts` 做了五件事：命中即返回、下载、校验、解包、
试跑。

```sh
if [[ -x "$target" && -s "$url_stamp" ]] && [[ "$(< "$url_stamp")" == "$url" ]]; then
  return 0
fi
if [[ "${FLUTTER_OHOS_SKIP_HOST_TOOLS_DOWNLOAD:-}" == "1" ]]; then
  return 0
fi
if ! curl -f --retry 3 --silent --location --output "$tmp_zip" "$url"; then
  rm -f -- "$tmp_zip"
  >&2 echo "OHOS: could not download the host engine tools from $url"
  return 0
fi
if ! unzip -tq "$tmp_zip" > /dev/null 2>&1; then
  rm -f -- "$tmp_zip"
  >&2 echo "OHOS: the downloaded host engine tools archive is corrupt; ignoring it."
  return 0
fi
```

解包时有一个很容易忽略的细节：**不能原地覆盖**。

```sh
# The kernel can refuse to truncate a binary that is mapped by a stale
# process; move the old entries aside instead of overwriting in place.
for entry in "$extract_dir"/linux-arm64/*; do
  base="$(basename "$entry")"
  dest="$engine_dir/linux-arm64/$base"
  if [[ -e "$dest" ]]; then
    mv -f "$dest" "$dest.ohos-old.$$" 2>/dev/null || true
  fi
  mv -f "$entry" "$dest"
  rm -rf -- "$dest.ohos-old.$$" 2>/dev/null || true
done
```

### 8.3 失败只告警

安装完成后还会用 `flutter_tester --help` 试跑一次，失败就不写标记、仅告警：

```sh
if ! "$engine_dir/linux-arm64/flutter_tester" --help > /dev/null 2>&1; then
  >&2 echo "OHOS: the downloaded flutter_tester cannot run on this machine."
  >&2 echo "OHOS: flutter test stays disabled until it is rebuilt."
  return 0
fi
```

这个设计原则值得记住：**宿主工具缺失只应降级单个功能，不应阻塞 HAP 构建**。所以函数里所有
失败分支都是 `return 0` + 警告，只有全部成功才写 `url` 标记。

## 九、打包与发版

### 9.1 打包脚本

```bash
bin/internal/package_ohos_host_tools.sh --tag 3.50.0+ohos-1.3.1
# 产物在 dist/3.50.0+ohos-1.3.1/，含 SHA256SUMS
```

脚本会先检查 9 个必需文件（含 `icudtl.dat`），缺任何一个都会提示“先跑一次
`bin/flutter --version` 或按文档构建”。打包后用 `sha256sum` 生成 `SHA256SUMS`：

```bash
(cd "$OUT_DIR" && sha256sum dart-sdk-linux-arm64.zip dart-sdk-ohos-linux-arm64.zip \
  flutter_tools_aot.signed flutter_tools_aot.stamp gen_snapshot.signed \
  gen_snapshot_profile.signed ohos-host-artifacts-linux-arm64.zip > SHA256SUMS)
```

### 9.2 纯宿主批次只发 7 个

发版顺序与第 07 篇一致，但附件数量从 17 个降到 7 个：

1. 先完成发版提交（release notes、URL 清单、`docs/`）；
2. 用该提交重建 `flutter_tools_aot.signed` 并确认 stamp 与 HEAD 一致；
3. 跑打包脚本；
4. 建 Release、上传 7 个附件；
5. `bin/internal/dart-sdk-url.ohos` 保持指向 `3.50.0+ohos-1.3.0`。

### 9.3 `+` 的两种写法

这是 1.3.1 发版时新踩到的坑，必须写清楚：

```bash
# 建 Release：必须用字面量 +
gc release create '3.50.0+ohos-1.3.1' --target <commit> -F notes.md

# 上传附件：必须用 %2B
GC_TIMEOUT=900 gc release upload '3.50.0%2Bohos-1.3.1' -R oh-flutter/flutter_flutter dist/3.50.0+ohos-1.3.1/*
```

给 `create` 传 `%2B` 会先返回 404，同时在默认分支 HEAD 上留下一条 **tag 名含字面量
`%2B`** 的重复 Release。GitCode 没有删除 API，只能网页清理。

| 操作 | 写法 | 结果 |
| --- | --- | --- |
| `gc release create` | 字面量 `+` | 正常 |
| `gc release create` | `%2B` | 404 + 脏 Release |
| `gc release upload` | `%2B` | 正常挂载 |
| `gc release upload` | 字面量 `+` | 提示成功但不挂载 |
| 下载 URL | 字面量 `+` | 正常 |

> 一句话记忆：**create 用 `+`，upload 用 `%2B`，下载用 `+`。**

## 十、验证记录与收益

### 10.1 验证矩阵

| 验证项 | 结果 |
| --- | --- |
| `flutter test` | 模板工程 2 个用例通过，含 `Platform.isOhos == true` |
| `flutter build hap --release --no-codesign` | 成功，HAP 22.6 MB |
| 图标 tree-shaking | `MaterialIcons-Regular.otf` 裁到 1368 字节 |
| shader 预编译 | `shaders/test.frag` 产出 IPLR，2168 字节 |
| `flutter doctor -v` | HarmonyOS 工具链段显示“宿主工件就绪” |
| 单元测试回归 | `icon_tree_shaker_test.dart` 25 个用例通过 |
| 附件完整性 | `unzip -t` 通过，三个二进制均可执行 |

### 10.2 收益

- **测试能力**：从“完全不能跑测试”到“可以写主机单测、Widget 测试，且能断言鸿蒙平台行为”；
- **包体积**：图标字体从完整字体降到 1 KB 级，release HAP 少 1~2 MB；
- **启动开销**：shader 由运行时编译变为构建期编译，首帧更稳定；
- **发版成本**：纯宿主批次只传 7 个附件，不再重传几百 MB 引擎工件。

![Flutter Demo 在鸿蒙 PC 上正常运行](/images/ohos-pc/app-running.png)

上图为本系列验证用的 Flutter Demo。1.3.1 的改动全部在宿主侧，应用侧行为保持不变。

## 十一、仍然存在的限制

| 限制 | 原因 | 规避方式 |
| --- | --- | --- |
| 不能在宿主上交叉编译其它桌面目标 | 宿主 `frontend_server` 的 ABI 固定为 ohos | 用对应平台的 SDK |
| release 渲染后端在构建期固定 | release 忽略命令行 `--enable/--no-enable-impeller` | 改构建配置 |
| `--local-engine` 仍用缓存里的宿主工具 | `flutter test` 固定取 `linux-arm64/` | 按文档自行构建并放入缓存 |

另外，宿主引擎工具包**只能从本分支引擎源码构建**，不能复用官方 `linux-arm64` 工件；升级
引擎或升级 Dart 之后，`flutter_tester` / `impellerc` / `font-subset` 都需要重建。

## 十二、本篇踩坑记录

### 1. 在 release 目录编 tester

- **现象**：`flutter test` 报 `VM snapshot invalid`。
- **原因**：`DART_SNAPSHOT_STATIC_LINK` 只在 JIT 运行时下成立。
- **解决**：从 `out/ohos_debug_arm64` 取 `flutter_tester`。

### 2. 原地覆盖正在运行的二进制

- **现象**：解包时报截断失败，或新版本“装上了”却还是旧行为。
- **原因**：内核拒绝截断仍被映射的可执行文件。
- **解决**：先把旧文件 `mv` 走，再落位，最后删除备份。

### 3. 在 /tmp 里验证二进制

- **现象**：`Permission denied`，但文件权限是 `0755`。
- **原因**：`/tmp` 是 `noexec`。
- **解决**：在 `bin/cache` 或其它可执行目录验证。

### 4. 忘记 strip 就签名

- **现象**：`WriteCodeSignBlock` 报错。
- **原因**：产物里已有需要清理的段。
- **解决**：先 `llvm-strip -s`，再 `binary-sign-tool`。

### 5. 打包时缺 icudtl.dat

- **现象**：打包脚本直接退出，提示缺少文件。
- **原因**：只拷了三个二进制，没拷 ICU 数据。
- **解决**：从 `flutter/third_party/icu/flutter_desktop/icudtl.dat` 补一份。

### 6. `gc release create` 用了 %2B

- **现象**：命令报错，Release 列表里多出一条奇怪的 tag。
- **原因**：`create` 不编码，`%2B` 被当成字面 tag 名。
- **解决**：`create` 用字面量 `+`，只给 `upload` 用 `%2B`；脏数据网页删除。

### 7. 环境变量残留导致不下载

- **现象**：换机器后 `flutter test` 仍不可用，且没有任何下载日志。
- **原因**：shell 里残留 `FLUTTER_OHOS_SKIP_HOST_TOOLS_DOWNLOAD=1`。
- **解决**：`unset` 后重跑 `flutter --version`。

## 总结

`3.50.0+ohos-1.3.1` 用一次“纯宿主补丁”关掉了 1.3.0 的三条已知限制：核心动作是把
`flutter_tester`、`impellerc`、`font-subset`、`shader_lib` 以 `target_os="ohos"` 重建、
签名、打包，再由引导脚本自动分发；配套的三处 `flutter_tools` 改动分别解决 ICU 路径、
`frontend_server` 来源与 `record_use` 兼容性。

至此，第 08 篇索引里与本机工具链相关的问题已经闭环；后续版本的修复会继续补进那份索引，
并在出现独立修复批次时单独成篇——第 10 篇记录的就是 `1.3.2/1.3.3` 的热重载与 JIT 修复。

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！

---

**相关资源：**
- [开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)
- [Flutter OHOS 仓库](https://atomgit.com/oh-flutter/flutter_flutter)
- [Flutter OHOS Releases](https://atomgit.com/oh-flutter/flutter_flutter/releases)
- [3.50.0+ohos-1.3.1 Release](https://atomgit.com/oh-flutter/flutter_flutter/releases/tag/3.50.0+ohos-1.3.1)
- [3.50.0+ohos-1.3.0 Release（引擎附件所在）](https://atomgit.com/oh-flutter/flutter_flutter/releases/tag/3.50.0+ohos-1.3.0)
- [HarmonyOS PC 开发文档](https://atomgit.com/oh-flutter/flutter_flutter/blob/oh-3.50-dev/docs/ohos-pc-development.md)
- [GitCode 镜像](https://gitcode.com/oh-flutter/flutter_flutter)
- [Flutter 测试文档](https://docs.flutter.dev/testing/overview)
- [Flutter Impeller 文档](https://docs.flutter.dev/perf/impeller)
- [package: record_use](https://pub.dev/packages/record_use)
- 下一篇：[热重载、JIT 与 1.3.3 宿主修复批次](/2026/11/18/ohos-pc-flutter-10/)
- 索引：[全流程踩坑总索引](/2026/11/18/ohos-pc-flutter-08/)
- 系列目录：[《在鸿蒙PC上进行Flutter开发》](/2026/11/18/ohos-pc-flutter-01/)
