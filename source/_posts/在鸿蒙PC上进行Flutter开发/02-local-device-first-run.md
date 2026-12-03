---
title: 在鸿蒙PC上进行Flutter开发：让本机成为 ohos-local 设备
date: 2026-11-18 08:14:00
tags: [HarmonyOS, Flutter, 在鸿蒙PC上进行Flutter开发]
categories: [鸿蒙, Flutter, 在鸿蒙PC上进行Flutter开发]
author: 少湖
cover: https://blog.shaohushuo.com/images/flutter-ohos.jpg
permalink: /2026/11/18/ohos-pc-flutter-02/
---

## 前言

欢迎加入[开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)。

上一篇我们把工具链装好了，但真正开始跑的时候，很多人会卡在第一个反直觉的地方：

```bash
$ hdc list targets
[Empty]
```

明明我就坐在一台 HarmonyOS PC 前面，Flutter 却告诉我“没有设备”。这不是 hdc 坏了，
而是 **hdc 的设备模型里根本没有“本机”这个概念**。hdc 只枚举通过 USB / TCP 连接的外部
设备，永远不会把宿主自己列出来。

这一篇就来解决这个问题：Flutter 如何把 HarmonyOS PC 自己识别成一台
`HarmonyOS local (desktop)` 设备，以及第一次 `flutter run` 背后到底准备了什么。

## 一、hdc 的设备模型与本机盲区

先把结论说清楚：

1. `hdc list targets` 列出的是 **hdc 连接**，不是“系统里有哪些可运行目标”；
2. 本机不是 hdc 连接，所以永远不会出现在 `hdc list targets` 里；
3. 但本机确实能运行 `bm`、`aa`、`param`、`hilog` 这些系统工具，因此可以被当作设备。

```bash
$ hdc list targets
[Empty]

$ which bm aa param hilog
/usr/bin/bm
/usr/bin/aa
/usr/bin/param
/usr/bin/hilog
```

这就产生了一个“设备发现”的空白：系统工具都在，但设备列表里没有本机。

> 关键认知：**HarmonyOS PC 是设备，但不是 hdc 设备**。Flutter 需要额外造一个
> `ohos-local` 来代表它。

## 二、ohos-local 设备是如何实现的

### 2.1 设备发现入口

Flutter 的 OHOS 设备发现逻辑在 `ohos_device_discovery.dart`。它在解析完 hdc 输出之后，
会额外判断当前宿主是不是 HarmonyOS：

```dart
// A HarmonyOS host is itself a HarmonyOS device; hdc never lists it.
if (_isHarmonyOSHost && _ohosSdk != null) {
  devices.add(
    OhosLocalDevice(
      logger: _logger,
      ohosSdk: _ohosSdk,
      processManager: _processManager,
    ),
  );
  _lastIssue = null;
}
```

这段代码解决了两件事：

- 即使 `hdc list targets` 为空，设备列表里也会有本机；
- `flutter devices` 不会因为 hdc 为空而报“未检测到设备”。

### 2.2 desktop / 2in1 判定

`OhosLocalDevice` 继承自 `OhosDevice`，但在构造时把 category 固定成 `desktop`：

```dart
super(
  kOhosLocalDeviceId,
  deviceCodeName: 'local',
  logger: logger,
  ohosSdk: ohosSdk,
  processManager: processManager,
  // The machine is a HarmonyOS PC, not a phone: it is a desktop target.
  category: Category.desktop,
);
```

设备 id 是 `ohos-local`，显示名是 `HarmonyOS local`：

```dart
static const String kOhosLocalDeviceId = 'ohos-local';

@override
String get name => 'HarmonyOS local';
```

所以 `flutter devices` 里会看到：

```text
HarmonyOS local (desktop) • ohos-local • ohos-arm64 • OpenHarmony-7.0.0.109 (API 26)
```

这也是为什么你可以直接 `flutter run -d ohos-local`，而不需要插一台手机。

### 2.3 loopback 去重

打开无线调试后，`hdc list targets` 会出现一个 `127.0.0.1:<port>` 的回环目标。如果不处理，
Flutter 会把它当成第二台 `mobile` 设备，和 `ohos-local` 重复。

代码里用两个判断去掉它：

```dart
static bool _isLoopbackTarget(String deviceId) {
  return deviceId.startsWith('127.0.0.1:') ||
      deviceId.startsWith('[::1]:') ||
      deviceId.startsWith('localhost:');
}
```

```dart
if (_isHarmonyOSHost && _isLoopbackTarget(deviceId)) {
  // The hdc loopback target is this machine. `ohos-local` already
  // represents it, as a desktop device instead of a mobile one.
  continue;
}
```

> 如果你看到多出来一台 `mobile` 设备，id 是 `127.0.0.1:<port>`，说明这段去重没有生效，
> 或者你的分支还没带上这个修复。

## 三、flutter devices 的正确输出

环境正常时，`flutter devices` 应该同时看到本机与 Linux desktop（如果启用了）：

```bash
$ flutter devices
Found 2 connected devices:
  HarmonyOS local (desktop) • ohos-local • ohos-arm64 • OpenHarmony-7.0.0.109 (API 26)
  Linux (desktop)           • linux      • linux-arm64 • Linux HongMeng
```

| 设备 | id | 类型 | 来源 |
| --- | --- | --- | --- |
| HarmonyOS local | `ohos-local` | desktop | Flutter 注入的宿主设备 |
| Linux desktop | `linux` | desktop | Flutter 的 Linux embedder |
| 外接鸿蒙手机 | `<ip>:<port>` | mobile | `hdc list targets` |
| 回环目标 | `127.0.0.1:<port>` | 不应出现 | hdc 无线调试，需去重 |

`hdc list targets` 与 `flutter devices` 的差异，正是这一篇的核心：

| 命令 | 是否包含本机 | 用途 |
| --- | --- | --- |
| `hdc list targets` | 否 | 看 USB / TCP 连接 |
| `flutter devices` | 是 | 看 Flutter 可用目标 |
| `flutter run -d ohos-local` | 是 | 直接跑本机 |

![鸿蒙 PC 上运行的 Flutter Demo](/images/ohos-pc/app-running.png)

上图就是 `flutter run -d ohos-local` 之后，应用以独立窗口运行在 HarmonyOS PC 桌面上的效果。

## 四、无线调试与 hdc 通道

### 4.1 打开开发者选项

安装 HAP 需要 `bm install`，而普通终端进程带有 HAP token，直接执行会被拒绝。可行路径是
走 **无线调试的 hdc 通道**（以 uid 2000 执行）。先打开：

1. 设置 → 系统 → 开发者选项；
2. 打开“无线调试”；
3. 记录当前端口，或让 Flutter 自己读。

### 4.2 tconn 与授权

```bash
HDC="$HOME/command-line-tools/sdk/default/openharmony/toolchains/hdc"
PORT="$(param get persist.hdc.port)"
$HDC tconn "127.0.0.1:$PORT"
$HDC list targets -v
```

首次连接可能返回：

```text
[Fail]UnAuthorized
```

这时需要在屏幕上点“允许”。授权后再次 `list targets` 应看到：

```text
127.0.0.1:<port>  TCP  Connected  localhost  hdc
```

### 4.3 persist.hdc.port

端口不是固定的，最稳妥的方式是读系统参数：

```bash
param get persist.hdc.port
# 例如 38859
```

Flutter 的 `OhosLocalDevice` 会在安装时自动发现这个端口，并复用同一个 hdc 目标，
因此正常情况下你不需要手动 `tconn`。

> 如果 `param get` 为空，说明无线调试没有真正开启，或者当前 shell 读不到该参数。

## 五、首次 flutter run 的完整日志

```bash
cd example
flutter run -d ohos-local
```

一次成功的首次运行大致会经历：

```text
Launching lib/main.dart on HarmonyOS local in debug mode...
Running Gradle task...            # 实际是 hvigor/ohpm
Building HAP...
Built build/ohos/hap/entry-default-signed.hap
Installing...
Execute attach command
Syncing files to device HarmonyOS local...
A Dart VM Service on HarmonyOS local is available at: http://127.0.0.1:xxxxx/
The Flutter DevTools debugger and profiler is available at: ...
```

几个关键节点：

1. `Built ...-signed.hap`：hvigor 完成打包与签名；
2. `Execute attach command`：通过 hdc 启动 Ability；
3. `Syncing files to device`：debug 模式同步 kernel；
4. `Dart VM Service`：热重载与调试通道就绪。

热重载：

```text
r  Reloaded 1 of 2 libraries in 123ms.
R  Restarting application.
```

## 六、宿主工件自动引导

第一次运行时，`bin/cache` 里会自动准备一批宿主工件。理解它们，才能理解后面的 AOT 与 Impeller。

### 6.1 为什么需要 musl Dart SDK

官方 Dart SDK 没有 HarmonyOS / musl aarch64 版本，而 HarmonyOS 内核又拒绝
`mprotect(PROT_EXEC)` 对文件映射生效，所以：

- glibc 动态加载器无法工作；
- 未签名的 ELF / AOT 快照无法执行；
- 必须使用 **musl + 签名** 的宿主工具。

`bin/internal/shared.sh` 在检测到 `uname -s == HarmonyOS` 时，会：

1. 复用或下载 `dart-sdk-linux-arm64.zip` 到 `bin/cache/dart-sdk`；
2. 准备 `dart-sdk-ohos`（HAP 构建用的 `dartaotruntime` + `frontend_server`）；
3. 准备签名后的 `flutter_tools_aot.signed`；
4. 准备 `gen_snapshot` 与 `gen_snapshot_profile`。

### 6.2 签名 AOT 快照

`flutter_tools` 在 HarmonyOS 上不能跑 JIT 快照，只能跑 AOT：

```bash
# 伪代码：实际由 shared.sh 执行
dart compile aot-snapshot bin/flutter_tools.dart -o flutter_tools_aot.snapshot
llvm-strip -s flutter_tools_aot.snapshot -o flutter_tools_aot.stripped
binary-sign-tool sign -inFile flutter_tools_aot.stripped \
  -outFile flutter_tools_aot.signed \
  -keyAlias "openharmony software signature" -keyPwd 123456 \
  -keystoreFile OpenHarmony.p12 -keystorePwd 123456 \
  -signAlg SHA256withECDSA -selfSign 1 \
  -profileFile SgnedReleaseProfileTemplate.p7b
chmod +x flutter_tools_aot.signed
```

> 必须先 `llvm-strip -s` 再签名，否则 `binary-sign-tool` 会报 `WriteCodeSignBlock` 错误。

### 6.3 下载、stamp 与离线回退

宿主工件挂在 Flutter OHOS 的 Release 上，首次运行会自动下载。判断是否需要更新靠 stamp：

```bash
echo "<git rev-parse HEAD>:<$FLUTTER_TOOL_ARGS>" > bin/cache/flutter_tools_aot.stamp
```

- stamp 与当前 revision 一致 → 直接复用；
- 不一致 → 先尝试下载同一 Release 的 `flutter_tools_aot.signed`；
- 下载失败或不可执行 → 用 SDK 自带签名工具本地重建（约 1 分钟）。

离线环境可以强制本地重建：

```bash
export FLUTTER_OHOS_SKIP_HOST_TOOLS_DOWNLOAD=1
flutter --version
```

| 工件 | 路径 | 作用 |
| --- | --- | --- |
| musl Dart SDK | `bin/cache/dart-sdk` | 运行 flutter_tools |
| OHOS Dart 运行时 | `bin/cache/dart-sdk-ohos` | HAP 构建的 dartaotruntime |
| flutter_tools AOT | `bin/cache/flutter_tools_aot.signed` | 签名后的工具快照 |
| gen_snapshot | `bin/cache/ohos-host-tools/gen_snapshot` | release AOT |
| gen_snapshot_profile | `bin/cache/ohos-host-tools/gen_snapshot_profile` | profile AOT |

## 七、常见启动失败

| 现象 | 原因 | 解决 |
| --- | --- | --- |
| `hdc list targets` 为空 | 本机不是 hdc 设备 | 用 `flutter devices` 看 `ohos-local` |
| 多出 `127.0.0.1:<port>` 的 mobile | loopback 去重失效 | 更新 flutter_tools |
| `UnAuthorized` | 无线调试未授权 | 屏幕点“允许” |
| `bm install` 被拒绝 | 普通终端 uid 不对 | 走 hdc 无线调试通道 |
| 窗口刚出现就消失 | 锁屏销毁窗口 | `power-shell wakeup` |
| 启动即黑屏 | Impeller delegate 问题 | 见第 05 篇 |
| 找不到签名工具 | `HOS_SDK_HOME` 未设置 | 导出 SDK 根目录 |

启动前建议先唤醒屏幕：

```bash
power-shell wakeup
power-shell timeout -o 600000
```

> 锁屏会导致 `Ability onWindowStageDestroy`，表现非常像“应用启动即崩溃”，这是排查时
> 最容易误判的一类问题。

## 八、验证清单

1. `flutter devices` 能看到 `HarmonyOS local (desktop) • ohos-local`；
2. `hdc list targets` 为空时也不影响本机运行；
3. `flutter run -d ohos-local` 能完成安装并输出 VM Service 地址；
4. 按 `r` 能热重载，按 `R` 能热重启；
5. `bin/cache/flutter_tools_aot.stamp` 与 `git rev-parse HEAD` 一致；
6. 锁屏唤醒后应用窗口仍然存在。

日志过滤：

```bash
hdc shell "hilog -x" | grep -E "first-frame|Swapchain|Invalid VkImage|Dart VM Service" | tail -20
```

## 九、小结

这一篇解决了“本机不是设备”的认知问题：

- hdc 只枚举外接设备，本机由 Flutter 额外注入为 `ohos-local`；
- 设备类型是 `desktop`，所以 `flutter devices` 显示为桌面目标；
- 安装必须走无线调试的 hdc 通道，普通终端会被 uid 限制；
- 首次运行会自动准备 musl Dart SDK 与签名 AOT 快照。

下一篇进入 HAP 构建：签名证书、hvigor、`bm install`、热重载与日志排查。

## 本篇踩坑记录

### 1. hdc 看不到本机

- **现象**：`hdc list targets` 返回 `[Empty]`，但本机就是 HarmonyOS PC。
- **原因**：hdc 只枚举 USB / TCP 连接，不枚举宿主。
- **解决**：用 `flutter devices` 看 `ohos-local`，不要用 hdc 判断本机。

### 2. 多出一台 loopback mobile 设备

- **现象**：`flutter devices` 出现 `127.0.0.1:<port>` 的 mobile 设备。
- **原因**：无线调试的回环目标被当成外接设备。
- **解决**：`ohos_device_discovery.dart` 中对 `_isLoopbackTarget` 去重。

### 3. tconn 未授权

- **现象**：`hdc tconn` 返回 `[Fail]UnAuthorized`。
- **原因**：首次连接需要在设备屏幕上确认。
- **解决**：点“允许”，再 `hdc list targets -v` 确认状态为 Connected。

### 4. 端口写死

- **现象**：换一次无线调试，端口就变了，脚本失效。
- **原因**：端口是动态分配的。
- **解决**：读 `param get persist.hdc.port`，或让 Flutter 自动发现。

### 5. 锁屏导致“启动即崩溃”

- **现象**：应用窗口一闪而过，hilog 出现 `Ability onWindowStageDestroy`。
- **原因**：锁屏会销毁窗口。
- **解决**：`power-shell wakeup` 并延长息屏时间。

### 6. 宿主工具无法执行

- **现象**：`dart` / `gen_snapshot` 报无法加载或权限错误。
- **原因**：glibc 工具在 HarmonyOS 内核上无法运行；未签名 AOT 无法映射执行。
- **解决**：使用 musl 版并 `llvm-strip -s` + `binary-sign-tool` 签名。

### 7. stamp 失配触发重建

- **现象**：切换 tag 后第一次 `flutter` 命令变慢，日志提示重建 AOT。
- **原因**：`flutter_tools_aot.stamp` 记录的是 revision。
- **解决**：这是正常行为；离线时设置 `FLUTTER_OHOS_SKIP_HOST_TOOLS_DOWNLOAD=1`。

## 相关资源

- [开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)
- [Flutter OHOS 仓库](https://atomgit.com/oh-flutter/flutter_flutter)
- [Flutter OHOS Releases](https://atomgit.com/oh-flutter/flutter_flutter/releases)
- [HarmonyOS PC 开发指南](https://atomgit.com/oh-flutter/flutter_flutter/blob/oh-3.50-dev/docs/ohos-pc-development.md)
- [bm 工具文档](https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/bm-tool.md)
- [Flutter 设备管理文档](https://docs.flutter.dev/reference/flutter-cli)
- [Flutter 热重载文档](https://docs.flutter.dev/tools/hot-reload)
- 上一篇：[环境搭建与工具链准备](/2026/11/18/ohos-pc-flutter-01/)
- 下一篇：[HAP 构建、签名、安装与日常开发](/2026/11/18/ohos-pc-flutter-03/)

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！
