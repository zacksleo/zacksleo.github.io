---
title: 在鸿蒙PC上进行Flutter开发：热重载、JIT 与 1.3.3 宿主修复批次
date: 2026-11-18 09:10:00
tags: [HarmonyOS, Flutter, 在鸿蒙PC上进行Flutter开发]
categories: [鸿蒙, Flutter, 在鸿蒙PC上进行Flutter开发]
author: 少湖
cover: https://blog.shaohushuo.com/images/flutter-ohos.jpg
permalink: /2026/11/18/ohos-pc-flutter-10/
---

## 前言

欢迎加入[开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)。

这是《在鸿蒙PC上进行Flutter开发》系列的第 10 篇。

第 09 篇收尾时，`3.50.0+ohos-1.3.1` 已经让 `flutter test`、图标裁剪与 shader 预编译重新可用。
但真机日常开发还有一批“不致命、却天天遇到”的问题：

- 按 `r` 热重载，终端永远只打印 `Reloaded 0 libraries`；
- `flutter create` 出来的新工程，第一次 `flutter run` 就报 `buildinfo.json5` 缺失；
- 锁屏状态下 `flutter run` 会静默卡住两分钟；
- `flutter doctor` 在鸿蒙 PC 上提示“请开 USB 调试”；
- 冷缓存下第一次运行，`flutter_tools` 会连编两遍；
- 打包出的宿主工件比预期大了一倍。

这些问题的修复分两批落地：`3.50.0+ohos-1.3.2` 是**发布线同步批次**，`3.50.0+ohos-1.3.3`
是**宿主工件重发批次**。本文按“现象 → 根因 → 修复 → 验证”的顺序，把它们逐个拆开。

> 本文面向已经在鸿蒙 PC 上跑通 `flutter run` 的读者。第一次安装请先看第 02、03 篇。

## 一、两条修复线：1.3.2 与 1.3.3 分别做了什么

### 1.1 1.3.2：让一个 Release 自包含

1.3.1 的发布形态是“7 个宿主工件 + 11 个引擎附件跨 tag 引用”，这对下载端不友好：
`ArtifactUpdater` 只认白名单里的域名，首次下载宿主工件时会打印一句非常有误导性的
`This is likely a Flutter SDK bug.`。

1.3.2 做了三件事：

1. 把 `ohosReleaseBaseUrl` 加入下载白名单，直链下载不再触发误导性告警；
2. `dart-sdk-url.ohos` 与 `host-tools-url.ohos` 全部指向同一个 tag，**18 个附件 + `SHA256SUMS`
   单 Release 承载**；
3. 工程模板的 `deviceTypes` 默认声明 `phone / tablet / 2in1`，鸿蒙 PC 开箱即用。

```text
# 1.3.2 的 Release 形态
3.50.0+ohos-1.3.2/
├── ohos-arm64-artifacts.zip              # 引擎 debug
├── ohos-arm64-profile-artifacts.zip      # 引擎 profile
├── ohos-arm64-release-artifacts.zip      # 引擎 release
├── flutter_patched_sdk.zip
├── flutter_patched_sdk_product.zip
├── ...（共 11 个引擎附件）
├── dart-sdk-linux-arm64.zip              # 宿主 Dart SDK
├── dart-sdk-ohos-linux-arm64.zip         # 构建用 dartaotruntime + frontend_server
├── flutter_tools_aot.signed
├── flutter_tools_aot.stamp
├── gen_snapshot.signed
├── gen_snapshot_profile.signed
├── ohos-host-artifacts-linux-arm64.zip
└── SHA256SUMS
```

### 1.2 1.3.3：换掉两个 Dart SDK 压缩包

1.3.3 没有动引擎，`engine.version`（`371f77202a`）与 Dart `3.14.0` 与 1.3.2 完全相同。
它真正变化的只有两样：

- `dart-sdk-linux-arm64.zip` 与 `dart-sdk-ohos-linux-arm64.zip` 换成修复了 **FileStat 时间单位**
  与 **JIT 快照 mmap** 的运行时；
- `flutter_tools_aot.signed` 按本批次 commit 重建，`flutter_tools_aot.stamp` 同步更新。

| 批次 | 引擎附件 | 宿主工件 | 关键变化 |
| --- | --- | --- | --- |
| `1.3.1` | 11 个（引用 1.3.0） | 7 个 | 宿主引擎工具包首次发布 |
| `1.3.2` | 11 个（重挂载） | 7 个 | 单 Release 自包含、白名单、模板 |
| `1.3.3` | 11 个（重挂载） | 7 个 | Dart SDK 修复热重载与 JIT |

> 判断自己用的是哪一批，最快的方法是看 `bin/internal/host-tools-url.ohos` 里的 tag，
> 而不是看 `flutter --version` 的 frameworkVersion 缓存文件。

## 二、热重载为什么恒为 `Reloaded 0 libraries`

### 2.1 现象

应用已经跑起来，改一行 `lib/main.dart`，按 `r`：

```bash
flutter run -d ohos-local
# 修改 lib/main.dart 后按 r
# 期望：Reloaded 1 of 765 libraries
# 实际：Reloaded 0 libraries
```

更隐蔽的是，它不报错、不崩溃，只是“什么也没发生”。很多人会怀疑是文件监听没生效、
IDE 保存延迟，甚至怀疑热重载在鸿蒙上根本不支持。

### 2.2 根因：毫秒被当成微秒

`ProjectFileInvalidator` 判断“哪些文件变了”依赖 `FileStat.modified`。Dart 核心库从
`sdk/lib/io/file_system_entity.dart` 起，统一按**微秒**解释这个时间戳。

而 OHOS 侧的 `runtime/bin/file_ohos.cc` 直接把 `stat` 的**毫秒**填了进去。两者相差 1000 倍，
结果 `FileStat.modified` 落到 1970 年附近，于是：

1. `ProjectFileInvalidator` 认为所有源文件的 mtime 都比上次“更旧”；
2. 增量编译列表为空；
3. DevFS 没有新 kernel 可发；
4. 前端只能打印 `Reloaded 0 libraries`。

依赖 mtime 的增量构建同样受影响，只是没有热重载这么直观。

```diff
// fluttertpc_dart_sdk: runtime/bin/file_ohos.cc
-  return st.st_mtim.tv_sec * 1000 + st.st_mtim.tv_nsec / 1000000;      // 毫秒
+  return st.st_mtim.tv_sec * 1000000 + st.st_mtim.tv_nsec / 1000;      // 微秒，与 file_linux.cc 一致
```

> 这类“单位不一致”比崩溃更难查：两侧都是合法整数，只有语义错了。修复分支是
> `codex/fix-ohos-file-stat-time`。

### 2.3 修复后的验证

修复版 `dart.bin` 替换进 `bin/cache/dart-sdk/bin/` 后，修改文件再按 `r`：

```text
Performing hot reload...
Reloaded 1 of 765 libraries in 412ms.
```

同时 `dart run`、`dart analyze` 与依赖 mtime 的构建缓存都恢复正常。

![热重载生效后应用在鸿蒙 PC 上正常运行](/images/ohos-pc/app-running.png)

图：修复 FileStat 时间单位后，修改 `lib/main.dart` 按 `r` 即可看到界面更新。

### 2.4 补一条 trace：区分“没监控到”与“没改动”

即使根因修好了，下次遇到类似症状仍然需要快速定位。1.3.3 在 DevFS 里加了一行 trace：

```dart
// packages/flutter_tools/lib/src/devfs.dart
logger.printTrace(
  'DevFS: monitoring ${sources.length} sources '
  '(${compilerOutput.sources.length} from the compiler) for hot reload',
);
```

用 `flutter run -v` 时如果看到 `monitoring 0 sources`，就是监控链路的问题；如果看到几百个
source 却仍然 `Reloaded 0 libraries`，才去怀疑时间戳或文件系统。

## 三、JIT 快照：内核拒绝文件映射上的 `PROT_EXEC`

### 3.1 报错现场

`flutter test` 在 1.3.1 已经可用，因为它走的是 AOT 版 `flutter_tester`。但 `dart run`、
`dart test`、native assets 的 hooks runner 都依赖 app-jit 快照，于是会撞上另一堵墙：

```text
Failed to memory map snapshot: kernel-service.dart.snapshot
  at snapshot_utils.cc:130
```

文件存在、签名正确、权限 `0755`，却依然加载失败。

### 3.2 根因：`kReadExecute` 的零拷贝假设

Dart VM 加载 app-jit 快照时，会尝试把 instructions 段直接
`mmap(fd, PROT_READ | PROT_EXEC)` 映射进地址空间，也就是 `File::kReadExecute`。这样做
省一次拷贝，在 Linux/macOS 上很常见。

但 HarmonyOS 内核对**文件映射**追加 `PROT_EXEC` 是拒绝的：只允许加载器为已签名 ELF 建立
可执行映射。于是 `mmap` 直接失败，快照加载中止。

关键结论：

- 这不是签名问题，补签名不会让 `mmap` 成功；
- 也不是文件损坏，`sha256sum` 校验完全正常；
- 必须换一种映射策略，而不是换一个文件。

### 3.3 修复策略：匿名 RW 映射 + 读入 + `mprotect(RX)`

修复分支 `codex/fix-ohos-jit-snapshot-mmap` 的做法，与 Dart 在 macOS 上的 `should_copy`
路径一致：**先分配匿名内存，把快照内容读进去，再整体改成可读可执行**。

```cpp
// 思路示意：fluttertpc_dart_sdk runtime/bin/file_ohos.cc
void* address = mmap(nullptr, size, PROT_READ | PROT_WRITE,
                     MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
if (address == MAP_FAILED) return nullptr;

// 顺序读入快照内容（不建立文件映射）
if (pread(fd, address, size, 0) != static_cast<ssize_t>(size)) {
  munmap(address, size);
  return nullptr;
}

// 匿名映射上的 mprotect 不受“文件映射禁止 PROT_EXEC”的限制
if (mprotect(address, size, PROT_READ | PROT_EXEC) != 0) {
  munmap(address, size);
  return nullptr;
}
```

代价是启动时多一次内存拷贝，但换来了可用性。对于 `dart run` 这种开发期命令，完全值得。

### 3.4 还需要两个配套工具

只改 `mmap` 还不够，宿主内核只允许执行**已签名**的 ELF。于是 SDK 里补了两个脚本：

| 脚本 | 作用 | 触发时机 |
| --- | --- | --- |
| `tools/bootstrap_wrapper.py` | 把 `dart` 包成可执行引导壳，AOT 失败时回退 JIT | 编译 SDK 后 |
| `tools/sign_ohos_sdk.py` | 给 `dart`、`dartvm`、`dartaotruntime`、`bin/snapshots/*`、`bin/utils/*` 自签名 | 编译 SDK 后 |

```bash
cd fluttertpc_dart_sdk
python3 tools/build.py --mode release --arch arm64 \
  --gn-args 'target_os="ohos" dart_support_perfetto=false dart_sysroot=""' create_sdk
python3 tools/sign_ohos_sdk.py out/ReleaseARM64/dart-sdk
```

> 签名要在 `create_sdk` 之后做，而不是编译前。产物每次重建都会丢失签名段。

![给 SDK 内 ELF 自签名的终端日志](/images/ohos-pc/06-sign-terminal.png)

图：`binary-sign-tool` 自签名成功；未签名的 ELF 在鸿蒙宿主上会被内核拒绝执行。

## 四、`flutter test` 的本机运行补齐

### 4.1 `Unknown operating system`

`flutter test` 跑起来后，如果工程启用了 native assets（`hook/build.dart`），还会遇到：

```text
Unknown operating system: TargetPlatform.tester
```

原因很直接：`TargetPlatform.tester` 在宿主机上运行，但代码只处理了 macOS / Linux / Windows
三种宿主，鸿蒙宿主没有分支。

### 4.2 映射为 `OS.ohos` 并复用 Linux 资产目标

修复分两处。第一处把 tester 的宿主系统识别为 `OS.ohos`：

```dart
// packages/flutter_tools/lib/src/isolated/native_assets/native_assets.dart
case .tester:
  if (const LocalPlatform().isOhos) {
    return OS.ohos;
  } else if (const LocalPlatform().isMacOS) {
    return OS.macOS;
  } else if (const LocalPlatform().isLinux) {
    return OS.linux;
  }
```

第二处让 `FlutterTesterAssetTarget` 在 `OS.ohos` 下复用 `LinuxAssetTarget`：

```dart
// packages/flutter_tools/lib/src/isolated/native_assets/targets.dart
subtarget = switch (os) {
  OS.linux || OS.ohos => LinuxAssetTarget(
    supportedAssetTypes: supportedAssetTypes,
    architecture: architecture,
    cmakeBuildDirectory: null,
  ),
  ...
};
```

理由是：鸿蒙宿主上的 `flutter_tester` 本身就是 musl/POSIX 二进制，和 Linux 版的资产布局一致。
强行新写一个 target 只会增加维护面。

### 4.3 验证

```bash
flutter test
# 00:03 +12: All tests passed!
```

到这里，`dart run`、`dart test`、`flutter test` 三条链路在鸿蒙宿主上都闭环了。

## 五、首次 `flutter run` 的 `buildinfo.json5`

### 5.1 现象

```bash
flutter create --platforms=ohos demo_app
cd demo_app
flutter run -d ohos-local
# Exception: Failed to find buildinfo.json5 file:
#   .../ohos/entry/src/main/resources/rawfile/buildinfo.json5
```

新建工程里只有 `base/profile/buildinfo.json5` 模板，`rawfile/` 下的副本要等第一次构建才生成。
而 `_setBuildInfoFlag` 在构建前就要读写它，于是首次运行必然失败。

### 5.2 修复：模板播种或生成空结构

```dart
// packages/flutter_tools/lib/src/ohos/hvigor.dart
if (!file.existsSync()) {
  final String templatePath = globals.fs.path.join(
    ohosProject.flutterModuleDirectory.path,
    BUILD_INFO_JSON_PATH,
  );
  final File templateFile = globals.localFileSystem.file(templatePath);
  await file.parent.create(recursive: true);
  if (templateFile.existsSync()) {
    file = await templateFile.copy(file.path);
    try {
      templateFile.deleteSync();
    } on FileSystemException {
      // 删不掉就保留模板，不阻塞构建
    }
  } else {
    await file.writeAsString('{\n  "string": []\n}\n');
  }
}
```

这段逻辑刻意和 `OhosBuilder.copyFlutterBuildInfoFile` 保持一致：复制模板后删除模板，
避免下次构建时出现两份来源不同的 `buildinfo.json5`。

### 5.3 顺手的容错

同一个文件还有两个隐患：`jsonDecode` 的结果被硬 cast 成 `Map`，`string` 字段被硬 cast 成
`List`。只要工程里手改过这个文件，就会抛 `TypeError`，报错信息还完全指不到根因。

现在改成逐项判断：

```dart
final dynamic decoded = jsonDecode(content);
final Map<String, dynamic> json = decoded is Map<String, dynamic>
    ? decoded
    : <String, dynamic>{};
final List<dynamic> stringList =
    (json['string'] as List<dynamic>?) ?? <dynamic>[];
json['string'] = stringList;
```

| 输入 | 旧行为 | 新行为 |
| --- | --- | --- |
| 文件缺失 | 抛异常，首次 run 失败 | 模板播种 / 生成空结构 |
| `string` 不是列表 | `TypeError` | 视为空列表并回写 |
| 根节点不是对象 | `TypeError` | 视为空对象 |

> 工具链处理“用户可编辑的工程文件”时，永远不要假设结构一定合法。

## 六、锁屏：从静默两分钟到 30 秒报原因

### 6.1 `10106102`

HarmonyOS 锁屏时拒绝把应用拉到前台：

```bash
hdc shell aa start -a EntryAbility -b com.example.demo
# Error Code:10106102 The device screen is locked
```

开发者模式下系统也不会自动解锁。更麻烦的是两种情况：

1. `aa start` 直接失败，但 `flutter_tools` 还在等 VM Service；
2. ability 先启动、随后被窗口管理器销毁，留下一个死进程和一个失效的 VM Service URI。

旧实现会对着失效 URI 重试两分钟，终端没有任何有效信息。

### 6.2 三道快速失败

修复后有三道判定，逐层收窄：

1. `aa start` 输出命中 `10106102` 或 `screen is locked`，立即失败并给出中文提示；
2. 启动后约 1 秒内轮询 `pidof`，进程已退出就查 hilog；
3. VM Service 发现超过 60 秒，再补一次锁屏判定。

```bash
# 手工确认锁屏原因
hdc shell aa start -a EntryAbility -b com.example.demo
hdc shell pidof com.example.demo
hdc shell hilog -x | tail -n 200 | grep -i "screen is locked"
```

### 6.3 60 秒上限

`ProtocolDiscovery.uri` 是一个 Future，应用没走到引擎时它永远不完成。给它加上限：

```dart
// packages/flutter_tools/lib/src/ohos/ohos_device.dart
observatoryUri = await observatoryDiscovery?.uri.timeout(
  _vmServiceDiscoveryTimeout,
  onTimeout: () => null,
);

static const Duration _vmServiceDiscoveryTimeout = Duration(seconds: 60);
```

超时后不再复用“log reader 停止”的旧文案，而是明确说明等待时长与进程状态：

```text
Error waiting for a debug connection: no VM Service URI within 60s,
but the app process is still running.
  The engine may be stuck before `runApp`, or the observatory failed to start.
  hdc shell hilog | grep com.example.demo
```

### 6.4 `pidof` 改成异步、hilog 只看尾部

两个细节值得单独说：

- `pidof` 每次 `flutter run` 最多轮询 6 次，旧实现用 `runSync` 会阻塞整个 isolate 事件循环，
  现在改成 `await _processUtils.run(...)`；
- 锁屏判定只看 hilog **尾部 400 行**，否则上一次运行的锁屏日志会让这次误报。

```dart
final int start = lines.length > 400 ? lines.length - 400 : 0;
for (int i = lines.length - 1; i >= start; i--) {
  final String line = lines[i];
  if (!line.contains(bundleName)) continue;
  ...
}
```

> 日志判定的第一条规则：先限定时间窗口，再匹配关键字。整缓冲区 grep 一定会误报。

## 七、`flutter doctor`：本机不是“没设备”

### 7.1 `hdc list targets` 为空是正常的

在鸿蒙 PC 上，本机就是 `ohos-local`，不需要 USB 也不需要常开无线调试。但旧版 doctor 看到
`hdc list targets` 为空，就输出“请连接手机并开启 USB 调试”，完全是南辕北辙。

1.3.3 增加了一条宿主专用提示：

```dart
// packages/flutter_tools/lib/src/base/user_messages.dart
String get ohosDeviceLocalHost =>
    '本机即鸿蒙设备（ohos-local），`hdc list targets` 为空不影响本机开发。\n'
    '    仅首次安装或更新 HAP 需要临时打开「设置 → 系统 → 开发者选项 → 无线调试」。';
```

### 7.2 宿主架构被误判成 x64

`getCurrentHostPlatform()` 只判断了 `isLinux`，鸿蒙宿主于是落到默认分支，返回 x64 并打印
`Unsupported host platform, defaulting to Linux`。后果是宿主工件按错误架构查找。

```dart
// packages/flutter_tools/lib/src/build_info.dart
if (globals.platform.isLinux || globals.platform.isOhos) {
  return globals.os.hostPlatform;
}
```

| 检查项 | 修复前 | 修复后 |
| --- | --- | --- |
| 宿主架构 | 默认 x64 + 警告 | `linux_arm64` |
| `flutter devices` | 可能报无设备 | 显示 `HarmonyOS (desktop) • ohos-local` |
| 设备行格式 | `HarmonyOS local` | 与 macOS 桌面设备同构，带 API 等级 |

### 7.3 设备行与 API 等级

```text
HarmonyOS (desktop) • ohos-local • ohos-arm64 • HarmonyOS 7.0.0.109 (API 26) ohos-arm64
```

这一行同时给出了设备类型、设备 ID、目标 ABI、系统版本与 API 等级。排查“SDK 版本不匹配”时，
比原来只有一句 `HarmonyOS local` 有用得多。

## 八、`compilekey`：为什么 `flutter_tools` 会连编两遍

### 8.1 AOT 快照只能被编译它的 VM 加载

鸿蒙宿主不跑 JIT 版 `flutter_tools`，而是执行签名的 AOT 快照。AOT 快照与 Dart VM 的构建
身份强绑定：换一个 Dart SDK，旧快照就加载不了。因此 stamp 必须包含 Dart 版本：

```bash
# bin/internal/shared.sh
local revision="$(git -C "$FLUTTER_ROOT" rev-parse HEAD)"
if [[ ! -x "$FLUTTER_ROOT/bin/cache/dart-sdk/bin/dart" ]]; then
  "$FLUTTER_ROOT/bin/internal/update_dart_sdk.sh"
fi
local dart_id="$("$FLUTTER_ROOT/bin/cache/dart-sdk/bin/dart" --version 2>&1 | tr '\n' ' ')"
local compilekey="$revision:$FLUTTER_TOOL_ARGS:$dart_id"
```

### 8.2 冷缓存的时序陷阱

第一版实现是先算 key、再按需下载 Dart SDK。冷缓存下顺序变成：

1. `dart-sdk` 还不存在，`dart_id` 为空；
2. 用 `revision::` 写入 stamp，并编译一次；
3. 下载 Dart SDK；
4. 第二次运行算出 `revision::Dart 3.14.0 ...`，与 stamp 不匹配；
5. 再编译一次。

用户感知就是“第一次装完 SDK，第二次启动还在 Building flutter tool...”。

修复只有一行顺序调整：**先确保 Dart SDK 就绪，再取 `dart_id`**。实测冷缓存只编译一次，
第二次 1.3 秒直接命中。

### 8.3 打包脚本必须用同一个 key

`package_ohos_host_tools.sh` 也需要校验 stamp。它一度只算 `revision:tool_args`，于是打包时
必然报：

```text
Error: bin/cache/flutter_tools_aot.signed does not match <revision>.
```

现在两处共用同一套算法：

```bash
DART_ID="$("$CACHE/dart-sdk/bin/dart" --version 2>&1 | tr '\n' ' ')"
COMPILE_KEY="$REVISION:${FLUTTER_TOOL_ARGS:-}:$DART_ID"
STAMPED_KEY="$(cat "$CACHE/flutter_tools_aot.stamp" 2>/dev/null || true)"
if [[ "$STAMPED_KEY" != "$COMPILE_KEY" ]]; then
  >&2 echo "Error: bin/cache/flutter_tools_aot.signed does not match $REVISION."
  exit 1
fi
```

> 任何“两处各写一遍”的缓存键，最终都会漂移。要么抽公共函数，要么至少在两边写同样的注释。

## 九、打包：toybox 的 `tar` 与翻倍的体积

### 9.1 `--exclude` 不存在

鸿蒙 PC 上的 `tar` 是 toybox 实现，不支持 GNU 的 `--exclude`。最初脚本写的是：

```bash
tar -czf "$OUT_DIR/dart-sdk-linux-arm64.zip" --exclude='*.old' dart-sdk
# toybox: unknown option --exclude
```

更麻烦的是 `bin/cache` 里会累积 `*.old`、`*.prev`、`*.orig`、`*.sym` 备份，以及整个
`lib.old/` 目录，动辄几百 MB。直接打包会让下载体积翻倍。

### 9.2 暂存目录 + `find` 剪枝

现在的流程是：先 `cp -a` 到临时目录，再用 `find` 精确删除，最后打包。

```bash
STAGE_SDK="$(mktemp -d)"
trap 'rm -rf -- "$STAGE_SDK" "$STAGE_AOT"' EXIT

cp -a "$CACHE/dart-sdk" "$STAGE_SDK/"
find "$STAGE_SDK/dart-sdk" -name '*.old' -type d -prune -exec rm -rf -- {} +
find "$STAGE_SDK/dart-sdk" -type f \( \
  -name '*.old' -o -name '*.prev' -o -name '*.orig' -o -name '*.sym' \
  \) -delete
(cd "$STAGE_SDK" && zip -qry "$OUT_DIR/dart-sdk-linux-arm64.zip" dart-sdk)
```

两个容易忽略的点：

- `trap` 必须紧跟在 `mktemp` 之后，否则复制中途失败会泄漏 `/tmp` 目录；
- `OUT_DIR` 要先 `mkdir -p` 再转绝对路径，因为打包时 `cd` 到了暂存目录，相对路径会解析错。

### 9.3 `dart-sdk-ohos` 只留两个路径

HAP 构建只读 `dartaotruntime` 与 `frontend_server_aot.dart.snapshot` 两个路径，其余内容
（尤其是 `bin/utils` 下的调试工具）完全用不到。1.3.3 起打包时只保留这两个文件：

```bash
mkdir -p "$STAGE_AOT/dart-sdk-ohos/bin/snapshots"
cp -f "$CACHE/dart-sdk-ohos/bin/dartaotruntime" "$STAGE_AOT/dart-sdk-ohos/bin/"
cp -f "$CACHE/dart-sdk-ohos/bin/snapshots/frontend_server_aot.dart.snapshot" \
  "$STAGE_AOT/dart-sdk-ohos/bin/snapshots/"
```

| 包 | 1.3.2 体积 | 1.3.3 体积 | 说明 |
| --- | --- | --- | --- |
| `dart-sdk-linux-arm64.zip` | 含大量备份 | 仅保留运行所需 | 去除 `*.old` / `*.prev` / `*.orig` / `*.sym` |
| `dart-sdk-ohos-linux-arm64.zip` | 整树 | 两个文件 | 仅 `dartaotruntime` + AOT 快照 |
| `ohos-host-artifacts-linux-arm64.zip` | — | 不变 | 引擎宿主工具包 |

## 十、发布 1.3.3：18 个附件与 `GC_TIMEOUT`

### 10.1 全量挂载

1.3.3 沿用 1.3.2 的“单 Release 自包含”策略：4 个引擎 zip、2 个 patched_sdk、5 个 dart-sdk
共 11 个引擎附件，加上 7 个宿主工件，再加 `SHA256SUMS`。

```bash
export GC_TIMEOUT=600
TAG='3.50.0%2Bohos-1.3.3'

gc release upload "$TAG" dist/3.50.0+ohos-1.3.3/*.zip --replace
gc release upload "$TAG" dist/3.50.0+ohos-1.3.3/flutter_tools_aot.signed
gc release upload "$TAG" dist/3.50.0+ohos-1.3.3/SHA256SUMS
```

`GC_TIMEOUT=600` 不是可选项：`dart-sdk-linux-arm64.zip` 与三个引擎 zip 都在百 MB 级，
默认超时会表现为“传到一半就没有下文”。

### 10.2 `+` 的两种写法

```bash
# 建 Release：tag 用字面量 +
gc release create '3.50.0+ohos-1.3.3' --target <commit>

# 上传附件：tag 用 %2B
gc release upload '3.50.0%2Bohos-1.3.3' ./SHA256SUMS
```

| 场景 | 写法 | 写错的后果 |
| --- | --- | --- |
| `gc release create` | 字面量 `+` | 生成 tag 名含 `%2B` 的脏 Release，下载 404 |
| `gc release upload` | `%2B` | 提示成功但附件不挂载 |
| 浏览器/清单下载 | 字面量 `+` | 无 |

> **已挂 Release 的 tag 不要移动或删除**。GitCode 删除 tag 会连带清空 Release 与全部附件，
> 1.3.1 曾因此被清空，所有直链变成 404。

### 10.3 下载校验

```bash
BASE='https://atomgit.com/oh-flutter/flutter_flutter/releases/download/3.50.0+ohos-1.3.3'
curl -fL -o SHA256SUMS "$BASE/SHA256SUMS"
curl -fL -o dart-sdk-linux-arm64.zip "$BASE/dart-sdk-linux-arm64.zip"
grep 'dart-sdk-linux-arm64.zip' SHA256SUMS | sha256sum -c -
```

`curl -I` 返回 401 不代表文件缺失，AtomGit 对 HEAD 的鉴权行为与 GET 不一致。以
`-fL` 实际下载 + `sha256sum -c` 为准。

## 十一、升级与回归验证

### 11.1 升级步骤

1. 切到新 tag 并让清单生效：

```bash
cd flutter_flutter
git fetch origin --tags
git checkout 3.50.0+ohos-1.3.3
bin/flutter --version
```

2. 确认宿主工件已换新，而不是命中旧标记：

```bash
grep '3.50.0+ohos-1.3.3' bin/internal/host-tools-url.ohos
bin/cache/dart-sdk/bin/dart --version
```

3. 清理工程侧的旧 HAP 与 ohpm 缓存后重新构建：

```bash
cd demo_app
rm -rf ohos/oh_modules/.ohpm/flutter_native_* ohos/oh-package-lock.json5
flutter clean
flutter run -d ohos-local
```

### 11.2 回归清单

| 验证项 | 命令 | 通过标准 |
| --- | --- | --- |
| 热重载 | `flutter run` 后改文件按 `r` | `Reloaded 1 of N libraries` |
| JIT | `dart run tool/gen.dart` | 正常输出，无 `Failed to memory map snapshot` |
| 单元测试 | `flutter test` | 全部通过 |
| 首次运行 | 新建工程直接 `flutter run` | 不再报 `buildinfo.json5` 缺失 |
| 锁屏 | 锁屏后 `flutter run` | 30 秒内报锁屏原因 |
| doctor | `flutter doctor -v` | HarmonyOS 段显示本机提示 |
| HAP 构建 | `flutter build hap --release` | 成功且体积正常 |

### 11.3 自动化测试结果

`test/general.shard/ohos` 共 199 个用例，本次改动后仍有 2 个失败，均为改动前就存在的宿主
相关用例（`auth_test` 的 `aa start`、`hdc_server` 的 `getHdcServerPort`）；本次改动净修复
4 个失败。新增用例覆盖：

- 两份 `buildinfo.json5` 都缺失时生成空结构；
- 从 `base/profile` 模板播种并删除模板；
- `string` 字段非列表时的容错；
- 鸿蒙宿主 doctor 输出 `ohosDeviceLocalHost`。

## 十二、本篇踩坑记录

### 1. 用 `stat` 毫秒值填 `FileStat.modified`

- **现象**：热重载恒为 `Reloaded 0 libraries`，无任何报错。
- **原因**：Dart 侧按微秒解释，OHOS 侧填了毫秒。
- **解决**：`file_ohos.cc` 改为与 `file_linux.cc` 一致的微秒实现。

### 2. 以为 JIT 失败是签名问题

- **现象**：`Failed to memory map snapshot`，但 `sha256sum` 正常。
- **原因**：内核拒绝文件映射上的 `PROT_EXEC`。
- **解决**：匿名 RW 映射 + 读入 + `mprotect(RX)`，再给全部 ELF 自签名。

### 3. 冷缓存下 `flutter_tools` 连编两遍

- **现象**：第二次启动仍打印 `Building flutter tool...`。
- **原因**：先算 `compilekey` 再下载 Dart SDK，首次 stamp 里 `dart_id` 为空。
- **解决**：先 `update_dart_sdk.sh`，再取 `dart --version`。

### 4. 用 `runSync` 轮询 `pidof`

- **现象**：启动阶段 UI 卡顿，事件循环被阻塞。
- **原因**：同步子进程调用。
- **解决**：改成 `await _processUtils.run(...)`。

### 5. 整缓冲区 grep 锁屏日志

- **现象**：屏幕已解锁却仍提示锁屏。
- **原因**：上一次运行的 `screen is locked` 还在 hilog 里。
- **解决**：只看尾部 400 行。

### 6. toybox `tar` 不认 `--exclude`

- **现象**：`unknown option --exclude`，或打出的包体翻倍。
- **原因**：鸿蒙 PC 的 `tar` 是 toybox 实现。
- **解决**：`cp -a` 到暂存目录后 `find` 剪枝，再 `zip`。

### 7. 相对路径的 `OUT_DIR`

- **现象**：打包时 zip 落到了暂存目录。
- **原因**：`cd` 到暂存目录后相对路径重新解析。
- **解决**：先 `mkdir -p`，再 `OUT_DIR="$(cd "$OUT_DIR" && pwd)"`。

## 总结

`3.50.0+ohos-1.3.3` 是一次“小而关键”的宿主修复批次：Dart 运行时修好了 **FileStat 时间单位**
与 **JIT 快照 mmap** 两个底层问题，`flutter_tools` 补齐了首次运行、锁屏诊断、doctor、
native assets 与打包流程。它们单看都不算大改，但合在一起，才让鸿蒙 PC 上的日常开发从
“能跑”变成“顺手”。

如果你正在用 1.3.1 或更早版本，建议直接升级到 1.3.3：引擎附件逐字节相同，风险主要在宿主
工件，回退也只需要切回旧 tag。

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！

---

**相关资源：**
- [开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)
- [Flutter OHOS 仓库](https://atomgit.com/oh-flutter/flutter_flutter)
- [3.50.0+ohos-1.3.3 Release](https://atomgit.com/oh-flutter/flutter_flutter/releases/tag/3.50.0+ohos-1.3.3)
- [3.50.0+ohos-1.3.2 Release](https://atomgit.com/oh-flutter/flutter_flutter/releases/tag/3.50.0+ohos-1.3.2)
- [HarmonyOS PC 开发文档](https://atomgit.com/oh-flutter/flutter_flutter/blob/oh-3.50-dev/docs/ohos-pc-development.md)
- [GitCode 镜像](https://gitcode.com/oh-flutter/flutter_flutter)
- [Flutter 热重载文档](https://docs.flutter.dev/tools/hot-reload)
- [Flutter 测试文档](https://docs.flutter.dev/testing/overview)
- [Dart 编译与快照](https://dart.dev/tools/dart-compile)
- [Flutter Impeller 文档](https://docs.flutter.dev/perf/impeller)
- [bm 工具文档](https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/bm-tool.md)
- 下一篇：[多窗口、输入链路与 1.4.0 引擎批次](/2026/12/03/ohos-pc-flutter-11/)
- 上一篇：[flutter test、图标裁剪与 shader 预编译修复](/2026/11/18/ohos-pc-flutter-09/)
- 系列目录：[《在鸿蒙PC上进行Flutter开发》](/2026/11/18/ohos-pc-flutter-01/)
