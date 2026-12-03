---
title: 在鸿蒙PC上进行Flutter开发：多窗口、输入链路与 1.4.0 引擎批次
date: 2026-12-03 15:00:00
tags: [HarmonyOS, Flutter, 在鸿蒙PC上进行Flutter开发]
categories: [鸿蒙, Flutter, 在鸿蒙PC上进行Flutter开发]
author: 少湖
cover: https://blog.shaohushuo.com/images/flutter-ohos.jpg
permalink: /2026/12/03/ohos-pc-flutter-11/
---

## 前言

欢迎加入[开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)。

这是《在鸿蒙PC上进行Flutter开发》系列的第 11 篇。

前 10 篇解决的是“能不能跑”：设备发现、HAP 构建、AOT、Impeller、宿主工具包、热重载与 JIT。
`3.50.0+ohos-1.4.0` 把目标往前推了一步——**让 Flutter 应用在鸿蒙 PC 上像桌面应用一样工作**：

- 一个引擎可以同时承载多个窗口，popup / tooltip 有独立的原生窗口；
- 常规窗口可以按 `BoxConstraints` 约束拖拽缩放；
- 跨窗口点击不再穿透到后台 platform view；
- 共享引擎下关闭子窗口，不会把其它窗口的输入法一起带走；
- 内嵌 GIF 正确遵循循环次数，DevTools 能看内存；
- AOT 产物在构建期就校验目标平台，不再等真机白屏才发现。

这个批次同时修了一批 `flutter run` 的“玄学”问题：锁屏日志判新鲜、`pidof` 三态、compilekey 缓存、
Impeller 开关静默失效、SDK 根目录串味。本文按“能力 → 机制 → 坑 → 发版验证”拆开。

> 1.4.0 是引擎变更批次：3 档 `flutter.har` 必须重建，不能复用 1.3.3 的产物。

![Flutter 应用在鸿蒙 PC 上运行](/images/ohos-pc/app-running.png)

图：本系列验证用的 Flutter 应用；1.4.0 起同一引擎可以承载多个原生窗口。

## 一、1.4.0 在发布线上的位置

### 1.1 第八个 3.50.0 批次

`3.50.0+ohos-1.4.0` 是 3.50.0 发布线的第八个版本。上游基线、`engine.version`
（`371f77202a`）与 Dart `3.14.0` 都与 1.3.3 相同，但 OHOS embedder 的 **C++ 层与 ArkTS embedding
都改了**，所以发布形态和纯宿主批次不一样。

| 批次 | 类型 | 引擎 HAR | 宿主工件 | 主题 |
| --- | --- | --- | --- | --- |
| `1.3.1` | 纯宿主 | 复用 1.3.0 | 7 个 | flutter test / shader / 图标裁剪 |
| `1.3.2` | 发布线同步 | 复用 1.3.0 | 7 个 | 单 Release 自包含 |
| `1.3.3` | 纯宿主 | 复用 1.3.0 | 7 个 | 热重载与 JIT |
| `1.4.0` | 引擎变更 | **重建 3 档** | 7 个 | 多窗口、输入、DevTools |

### 1.2 18 个附件里，哪些真的变了

1.4.0 的 Release 仍然是 18 个附件 + `SHA256SUMS`，但来源分三类：

1. **3 个引擎 HAR**：按本分支源码重建，包含 `flutter.har`、`arm64_v8a_<mode>.har` 与
   `flutter_embedding_<mode>.har`；
2. **8 个引擎附件**：2 个 darwin-x64 `gen_snapshot`、2 个 `patched_sdk`、4 个 dart-sdk，
   与 1.3.3 逐字节相同，重新挂载；
3. **7 个宿主工件**：Dart SDK 与 1.3.3 相同，`flutter_tools_aot` 按本 tag commit 重建，
   宿主引擎工具包按新引擎重建。

```bash
TAG='3.50.0+ohos-1.4.0'
curl -fL -o SHA256SUMS \
  "https://atomgit.com/oh-flutter/flutter_flutter/releases/download/$TAG/SHA256SUMS"
wc -l SHA256SUMS
# 18
```

> 判断“要不要重新下载 HAR”，看 `engine/src/flutter` 是否变了，而不是看 `flutter --version`
> 里的 framework 版本号。

## 二、多窗口：按窗口原型重构宿主

### 2.1 三种窗口宿主

1.4.0 把 ArkTS 侧的窗口宿主按用途拆成三类，统一继承 `FlutterHostWindowSized`：

| 宿主 | 用途 | 关键行为 |
| --- | --- | --- |
| `RegularWindowHost` | 普通应用窗口、对话框 | 内容尺寸、最小/最大约束、可缩放 |
| `PopupWindowHost` | 菜单、下拉框、浮层 | 按内容定尺寸、跟随父窗口定位、可重定位 |
| `TooltipWindowHost` | 悬浮提示 | 按内容定尺寸、父窗口真实缩放时关闭 |

公共逻辑收敛到 `FlutterWindowHost` 与 `WindowingUtils.ets`：窗口创建、生命周期、
尺寸同步、焦点与激活不再各写一份。

```text
engine/src/flutter/shell/platform/ohos/flutter_embedding/flutter/src/main/ets/
└── embedding/ohos/windowing/
    ├── FlutterWindowHost.ets      # 窗口句柄、尺寸、约束、激活
    ├── RegularWindowHost.ets
    ├── PopupWindowHost.ets
    ├── TooltipWindowHost.ets
    ├── WindowHostContext.ets      # viewId ↔ 宿主窗口
    └── WindowingUtils.ets         # 坐标/密度/装饰高度换算
```

### 2.2 从 `runApp` 到 `runWidget`

多窗口应用的入口不再是单个 `runApp`，而是 `runWidget` + `WindowManager`。仓库里的
`examples/multiple_windows` 是最小参考实现：

```dart
// examples/multiple_windows/lib/main.dart
void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runWidget(const MultiWindowApp());
}

class _MultiWindowAppState extends State<MultiWindowApp> {
  final WindowController controller = WindowController(
    size: const Size(800, 600),
    title: 'Multi-Window Reference Application',
    delegate: MainControllerWindowDelegate(),
  );

  @override
  Widget build(BuildContext context) {
    return WindowManager(
      initialWindows: [
        WindowEntry(
          controller: controller,
          builder: (context) => MaterialApp(home: MainWindow(controller: controller)),
        ),
      ],
    );
  }
}
```

运行时要显式打开窗口能力：

```bash
flutter run -d ohos-local --enable-windowing
```

> 不开 `--enable-windowing` 时，窗口控制器构造会抛 `UnsupportedError`，这是有意为之：
> 多窗口会改变应用的生命周期语义，不能让老应用“悄悄”进入。

### 2.3 窗口生命周期

`WindowControllerDelegate` 负责窗口销毁、激活等回调。主窗口销毁时退出应用，是桌面应用的
常见约定：

```dart
class MainControllerWindowDelegate with WindowControllerDelegate {
  @override
  void onWindowDestroyed() {
    super.onWindowDestroyed();
    ServicesBinding.instance.exitApplication(AppExitType.required);
  }
}
```

## 三、窗口尺寸：约束、装饰高度与 DPI

### 3.1 Dart 侧只表达意图

`RegularWindowController` 接受首选尺寸与 `BoxConstraints`：

```dart
final controller = RegularWindowController(
  size: const Size(960, 640),
  constraints: const BoxConstraints(
    minWidth: 640,
    minHeight: 480,
    maxWidth: 1600,
    maxHeight: 1200,
  ),
  title: 'Flutter OHOS Desktop',
);
```

`size` 必须满足 `constraints`，否则构造期断言失败。这一点比“运行时悄悄裁剪”更容易排查。

### 3.2 原生侧负责换算

Dart 的尺寸是逻辑像素，OHOS 的 `window.resize` 需要物理像素。`FlutterWindowHost` 做了三件事：

1. 用 `densityPixels(window)` 把逻辑尺寸换算成物理尺寸；
2. 加上标题栏等装饰高度，保证 Dart 看到的是**内容区**尺寸；
3. 先夹到 `WindowLimits`，再调用 `resize`，失败只告警不崩溃。

```typescript
// FlutterWindowHost.ets
setWindowLimits(limits: window.WindowLimits): void {
  this.windowLimits = limits;
  if (!this.window) {
    Log.e(TAG, `setWindowLimits: no window for viewId=${String(this.viewId)}`);
    return;
  }
  const dpr = this.densityPixels(this.window);
  const phys: window.WindowLimits = {
    maxWidth: Math.round((limits.maxWidth ?? 0) * dpr),
    maxHeight: Math.round((limits.maxHeight ?? 0) * dpr),
    minWidth: Math.round((limits.minWidth ?? 0) * dpr),
    minHeight: Math.round((limits.minHeight ?? 0) * dpr),
  };
  this.window.setWindowLimits(phys).catch((e: Object) => {
    Log.w(TAG, `setWindowLimits failed viewId=${String(this.viewId)}: ${JSON.stringify(e)}`);
  });
}
```

Dart 侧调用 `setConstraints` 时，通过 FFI 落到 `InternalFlutter_Window_SetWindowConstraints`，
再进入上面的 ArkTS 方法：

```dart
// packages/flutter/lib/src/widgets/_window_ohos.dart
@override
@internal
void setConstraints(BoxConstraints constraints) {
  _ensureNotDestroyed();
  _OHOSPlatformInterface.setWindowConstraints(getWindowHandle(), constraints);
}
```

### 3.3 2in1 上的拖拽缩放

鸿蒙 PC（`2in1`）的窗口管理器本身支持拖拽缩放。Flutter 侧要做的是两件事：

- 在 `start_window.json` 里声明窗口可调整大小；
- 把 `BoxConstraints` 同步给系统，避免用户把窗口拖到比内容更小。

| 行为 | 系统窗口 | Flutter 内容 |
| --- | --- | --- |
| 用户拖拽放大 | 允许到 `maxWidth/maxHeight` | 布局按新尺寸重排 |
| 用户拖拽缩小 | 不小于 `minWidth/minHeight` | 不会出现负尺寸 |
| 代码调用 `setSize` | 先夹到 limits | 内容区尺寸同步更新 |

## 四、popup 与 tooltip：尺寸由内容决定

### 4.1 不再复用父窗口尺寸

旧实现里，popup / tooltip 往往按父窗口的大小创建，再靠 Dart 侧裁剪。1.4.0 改成：

1. Dart 传入 `contentSizeConstraints`；
2. 原生按内容测量结果创建子窗口；
3. 位置由 `platform_view_ohos_napi` 根据父窗口矩形计算。

这样菜单不会先闪一下全屏再缩回去，tooltip 也不会挡住整个窗口。

### 4.2 重定位是“移动 + 缩放”

popup 需要跟随锚点移动。`PopupWindowHost.updatePosition()` 先算目标矩形，再按需 `resize`，
最后 `moveWindowToAsync`：

```typescript
// PopupWindowHost.ets（节选）
const placement = await this.computePlacementRect(parentWnd, this.childLogicalSize(parentWnd));
if (!placement.placed) {
  return;
}
const r = placement.rect;
if (r.width > 0 && r.height > 0 &&
    (r.width !== this.lastWidth || r.height !== this.lastHeight)) {
  await win.resizeAsync(r.width, r.height);
  this.lastWidth = r.width;
  this.lastHeight = r.height;
}
await win.moveWindowToAsync(r.left, r.top);
this.lastLeft = r.left;
this.lastTop = r.top;
this.placedOnScreen = true;
```

几个工程细节值得注意：

- 先 `move` 再 `resize` 会闪，所以顺序是 **先 resize 再 move**；
- 位置没变就直接返回，避免每帧都调用系统接口；
- 所有异常都只记录日志，弹出层失败不应该拖垮主窗口。

> `updatePosition` 的注释里写的是“tolerance-filtered; best-effort”。窗口管理器的拒绝是
> 正常情况，不要把它当成致命错误。

### 4.3 Dart 侧的重定位入口

Dart 侧通过 FFI 符号触发原生重算：

```dart
static final void Function(Pointer<Void>) _updatePopupPositionPtr = _flutterLib
    .lookupFunction<_UpdatePopupPositionNative, void Function(Pointer<Void>)>(
      'InternalFlutter_Window_UpdatePopupPosition',
    );

static void updatePopupWindowPosition(Pointer<Void> windowHandle) =>
    _updatePopupPositionPtr(windowHandle);
```

`TooltipWindowHost` 对应 `InternalFlutter_Window_UpdateTooltipPosition`，语义相同。

## 五、跨窗口鼠标点击穿透

### 5.1 现象

开两个窗口，点击前台窗口的空白区域，后台窗口里的 WebView 却收到了点击。更诡异的是，
只有“按下并拖动到某个位置后松开”才稳定复现。

### 5.2 根因：鼠标包没有窗口归属

NAPI 传来的鼠标事件不带窗口标识，`TouchEventProcessor.postMouseEvent` 会广播给**每一个**
活跃的 `FlutterView`。跨区域拖入的合成分支又是这样算坐标的：

```text
event-window 坐标 - 当前窗口的 platform-view 偏移
```

两个坐标系混在一起，另一个窗口里的点击就可能“数值上”落进本窗口的 platform view，
被合成成一次完整点击。

### 5.3 用 `hover` 补上窗口归属

框架的 `MouseTracker` 会在指针进入视图时设置 `hover=true`，离开时通过 `hover(-1)` 清除。
这个标志只在指针**物理上位于该视图**时为真，正好可以当作缺失的窗口归属判断：

```typescript
// TouchEventProcessor.ets（节选）
} else if (!anyViewDown && params['hover'] &&
    mouseEvent.button != 0 && mouseEvent.action != MouseAction.Press &&
    this.checkHitPlatformViewByLocal(mouseEvent, params, densityPixels)) {
  // 跨区域拖入：合成 Press 补发
  let nodeController = params['nodeController'] as EmbeddingNodeController;
  let originalAction = mouseEvent.action;
  mouseEvent.action = MouseAction.Press;
  ...
}
```

同窗口拖入不受影响：拖动过程中指针一直在视图上，`hover` 早已为真。

| 场景 | `hover` | 结果 |
| --- | --- | --- |
| 本窗口内拖入 platform view | true | 正常合成 Press |
| 另一窗口点击/松开 | false | 不合成，事件进缓存由 Dart drain |
| 本窗口内直接点击 | true | 走缓存分支，避免双发 Press |

## 六、TextInput：共享引擎下的 per-view teardown

### 6.1 一个引擎、多个视图

多窗口共享一个 `FlutterEngine`，但每个窗口有自己的 `FlutterView` 和 `TextInputPlugin`。
问题出在 `flutter/textinput` 通道的处理器是**引擎级单槽**：

1. 关闭任意一个窗口触发 `destroy()`；
2. `destroy()` 调用 `setTextInputMethodHandler(null)`；
3. 剩下所有窗口的输入法一起失效，日志出现 `No registered handler`；
4. 更隐蔽的是，硬件按键走焦点视图自己的旧 plugin，而 `setClient` 落在最后注册的 handler，
   `clientId` 对不上，数字被静默丢弃。

### 6.2 注册栈：后注册者激活，释放后回退

修复把单槽改成**按视图的注册栈**：

```typescript
// TextInputChannel.ets
registerTextInputMethodHandler(handler: TextInputMethodHandler, viewId: string,
  editingStateAccessor?: () => ListenableEditingState): void {
  this.activateHandler(handler, viewId, editingStateAccessor);
}

getActiveEditingState(): ListenableEditingState | null {
  if (this.handlerEntries.length === 0) {
    return null;
  }
  const top = this.handlerEntries[this.handlerEntries.length - 1];
  return top.editingStateAccessor === undefined
    ? null
    : top.editingStateAccessor();
}
```

释放规则很关键：

- 释放栈顶 handler：回退到最近注册且仍挂载的视图；
- 释放非栈顶 handler：**不动**当前激活回调，否则会把活跃视图的光标位置、输入框矩形丢掉；
- `setTextInputMethodHandler(null)`：保留旧语义，清空全部。

### 6.3 每个回调都要问“我还是激活的吗”

`TextInputPlugin` 的 IMC 回调统一加守卫：

```typescript
private isActiveHandler(): boolean {
  if (this.owningChannel === undefined || this.owningChannel === null) {
    return true;
  }
  return this.owningChannel.textInputMethodHandler === this;
}
```

异步回调还要在回调内部**再查一次**，例如 `getDeviceList`：一次过期的 HIDE 会把新激活视图的
键盘藏起来；一次过期的 rebind 会用旧配置重建进程级 IMC 会话。

`destroy()` 也不再无条件 `hide()`：只有当前 handler 是激活者时才收键盘，否则只退订自己的
IMC 回调。

### 6.4 验证矩阵

| 场景 | 期望 |
| --- | --- |
| 主窗口 + 两个子窗口输入 | 数字、字母、中文 IME 均正常 |
| 跨窗口切换焦点 | `clientId` 跟随焦点，不丢键 |
| 关闭子窗口后继续输入 | 无 `No registered handler` |
| 关闭非栈顶子窗口 | 活跃视图光标/选区不变 |
| 每次按键 | 只产生一次 `updateEditingState` |

> 输入法问题是多窗口里最容易“看起来修好了”的一类：单窗口测试全过，一关窗口就复现。
> 回归时一定要覆盖“关闭后台窗口”这个动作。

## 七、GIF 循环与 DevTools 内存

### 7.1 内嵌 GIF 的 loop count

OHOS 的图像解码路径此前忽略了 GIF 帧内 loop count，导致“只播一次”的 GIF 无限循环。1.4.0
改为遵循嵌入的循环次数，`Image` 的 `gaplessPlayback` 等语义随之正确。

### 7.2 DevTools 内存面板需要设备侧接口

DevTools 的内存图表通过 VM Service 的 `flutterMemoryInfo` 取数，设备实现要提供
`queryMemoryInfo()`。OHOS 侧的实现是 `pidof` + `hidumper`：

```dart
// packages/flutter_tools/lib/src/ohos/ohos_device.dart
@override
Future<MemoryInfo> queryMemoryInfo() async {
  final String? packageName = _lastLaunchedPackage;
  if (packageName == null) {
    return const MemoryInfo.empty();
  }
  final RunResult pidResult = await _processUtils.run(
    hdcCommandForDevice(<String>['shell', 'pidof', packageName]),
  );
  final String pid = pidResult.stdout.trim().split(RegExp(r'\s+')).first;
  if (pidResult.exitCode != 0 || pid.isEmpty) {
    return const MemoryInfo.empty();
  }
  final RunResult memResult = await _processUtils.run(
    hdcCommandForDevice(<String>['shell', 'hidumper', '--mem', pid]),
  );
  if (memResult.exitCode != 0) {
    return const MemoryInfo.empty();
  }
  return parseHidumperMemDump(memResult.stdout) ?? const MemoryInfo.empty();
}
```

这里有两个防御点：

1. 应用已退出时 `pidof` 输出为空，此时**不能**拿旧 pid 去 `hidumper`；
2. `hidumper` 失败返回空 `MemoryInfo`，让 DevTools 显示“暂无数据”，而不是报错断开。

### 7.3 DevTools 版本

配套的 DevTools 换成带 OHOS 内存图表补丁的 2.60.0 构建（wasm），并从 CIPD 清单里移除旧条目，
避免两套来源打架。

| 能力 | 依赖 | 验证方式 |
| --- | --- | --- |
| 内存总览 | `queryMemoryInfo` | DevTools Memory 面板有曲线 |
| 快照 | VM Service | 能触发并下载 |
| 进程退出 | `pidof` 空值 | 面板显示无数据，不崩溃 |

## 八、AOT 产物校验：把白屏提前到构建期

### 8.1 错误平台的 `gen_snapshot`

已发布的 `ohos-*-darwin-x64.zip` 里，`gen_snapshot` 实际是按 **macOS target** 编的。它能把
Dart 代码编成 ELF，退出码 0，但产物在设备上会被运行时拒绝：

```text
Snapshot not compatible with the current VM configuration
```

用户看到的是启动白屏，日志里没有任何构建期线索。

### 8.2 从 ELF 里读 feature string

Dart 运行时会把构建配置以纯文本 feature string 写进 AOT 产物，例如：

```text
... arm64 ohos compressed-pointers product no-asan ...
```

1.4.0 在 `OhosAot` 完成后扫描 `app.so`，以 `product no-asan` 为锚点读最多 160 字节，
要求字符串里包含 `ohos`：

```dart
// packages/flutter_tools/lib/src/build_system/targets/ohos.dart（节选）
const marker = 'product no-asan';
final List<int> bytes = elf.readAsBytesSync();
// ... 找到 marker 后截取可读头部
featureString = ascii.decode(
  bytes.sublist(index, math.min(bytes.length, index + 160)),
  allowInvalid: true,
);
if (!featureString.contains('ohos')) {
  final String platformMatch = RegExp(r'(macos|windows|linux)')
      .firstMatch(featureString)?.group(1) ?? 'an unsupported';
  throw Exception(
    'The AOT snapshot for OHOS was produced by a gen_snapshot built for '
    '$platformMatch, so the app would only show a white screen on the '
    'device. ...',
  );
}
```

### 8.3 为什么不在运行时报错

运行时已经会报 `Snapshot not compatible`，但那时应用已经装到设备上，排查链路很长：

1. 先怀疑 HAP 没更新；
2. 再怀疑 HAR 缓存；
3. 再怀疑 ohpm 没解包；
4. 最后才想到 `gen_snapshot` 平台不对。

放到构建期，报错直接指向宿主工件与校验和，省掉一整轮猜测。

| 阶段 | 旧行为 | 新行为 |
| --- | --- | --- |
| 构建 | 成功 | 失败并指出 `gen_snapshot` 平台错误 |
| 安装 | 成功 | — |
| 启动 | 白屏 + 无有效日志 | — |

## 九、`flutter run`：锁屏、`pidof` 与日志新鲜度

### 9.1 日志流结束就判死

`ProtocolDiscovery.uri` 在日志读取器关闭时会以 `null` 完成。旧循环分不清“这一片超时”和
“日志流已经结束”，会一路空转到 10 分钟上限。现在用 `discoveryClosed` 标记：

```dart
var discoveryClosed = false;
final Future<Uri?> discovery = observatoryDiscovery.uri.then((Uri?) uri) {
  discoveryClosed = true;
  return uri;
});
while (observatoryUri == null) {
  observatoryUri = await discovery.timeout(
    _vmServiceDiscoverySlice, // 60s
    onTimeout: () => null,
  );
  if (discoveryClosed) {
    // 立即按锁屏 / 应用退出给出结论
  }
  ...
}
```

整体上限仍是 10 分钟，但每 60 秒探测一次进程：死了立刻失败，活着继续等。这样既不会误杀
慢启动的 2in1 冷启动，也不会对着死进程干等。

### 9.2 `pidof` 是三态，不是布尔

`hdc` 会把自己的错误写到 stdout（`[Fail]ExecuteCommand need connect-key`），有些版本还返回 0。
旧代码只看 stdout 是否为空，于是“探针失败”被当成“进程消失”：

```dart
static bool? interpretPidofProbe(int exitCode, String stdout, String stderr) {
  final String output = '$stdout\n$stderr'.toLowerCase();
  if (exitCode > 1 || output.contains('[fail]') || output.contains('error')) {
    return null; // 无法判断
  }
  return stdout.trim().isNotEmpty;
}
```

配套的 `classifySettleProbes` 只在“先看到存活、随后消失”时判失败；从头到尾都没看到存活，
只能算 unknown，不能据此宣告应用已退出。

### 9.3 hilog 时间戳与跨年

锁屏判定还有一个隐蔽 bug：`hilog -r` 被拒时，缓冲区里可能留着**上一次**运行的
`screen is locked`。修复后只认 `aa start` 之后写入的日志：

```dart
static DateTime? parseHilogTimestamp(String line, {DateTime? now}) {
  final RegExpMatch? match =
      RegExp(r'^\s*(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3})')
          .firstMatch(line);
  if (match == null) return null;
  final DateTime reference = now ?? DateTime.now();
  final stamp = DateTime(reference.year, int.parse(match[1]!), int.parse(match[2]!),
      int.parse(match[3]!), int.parse(match[4]!), int.parse(match[5]!),
      int.parse(match[6]!));
  // 12 月的日志在 1 月读到，归到上一年
  if (stamp.isAfter(reference.add(const Duration(days: 1)))) {
    return DateTime(reference.year - 1, stamp.month, stamp.day, stamp.hour,
        stamp.minute, stamp.second, stamp.millisecond);
  }
  return stamp;
}
```

三处锁屏探测都带上 `since: launchStartedAt` 与 5 秒容差；锁屏日志命中时优先报锁屏，
不再退回 VM Service 空等。

## 十、compilekey：把 60ms 的探针缓存起来

### 10.1 为什么 key 里要有 Dart 身份

鸿蒙宿主执行的是签名的 AOT `flutter_tools` 快照，AOT 快照只能被编译它的 VM 加载。换 Dart SDK
后如果 stamp 不变，就会加载失败或跑旧逻辑。因此 key 是：

```text
<revision>:<FLUTTER_TOOL_ARGS>:<dart_id>
```

### 10.2 缓存放进 SDK 目录

`dart --version` 大约 60ms，每条 `flutter` 命令都跑一次并不划算。1.4.0 把结果缓存在
`bin/cache/dart-sdk/.ohos-dart-id`：

```bash
function _ohos_compilekey () {
  local revision="$1"
  COMPILE_KEY="$revision:$FLUTTER_TOOL_ARGS"
  if [[ "$OHOS_HOST_OS" != "HarmonyOS" ]]; then
    return
  fi
  local dart="$FLUTTER_ROOT/bin/cache/dart-sdk/bin/dart"
  local id_file="$FLUTTER_ROOT/bin/cache/dart-sdk/.ohos-dart-id"
  local dart_id=""
  if [[ -s "$id_file" && ! "$dart" -nt "$id_file" ]]; then
    dart_id="$(< "$id_file")"
  fi
  if [[ "$dart_id" != *"Dart SDK version:"* ]]; then
    dart_id="$("$dart" --version 2>&1 | tr '\n' ' ')"
    if [[ "$dart_id" == *"Dart SDK version:"* ]]; then
      printf '%s' "$dart_id" > "$id_file.tmp" &&
        mv -f "$id_file.tmp" "$id_file" || true
    else
      dart_id="unavailable"
    fi
  fi
  COMPILE_KEY="$COMPILE_KEY:$dart_id"
}
```

三个设计点：

1. 缓存放在 SDK 目录里，`update_dart_sdk.sh` 整体替换目录时缓存自然失效；
2. `-nt` 还能覆盖“本地重建后原地覆盖 `dart.bin`”的情况；
3. 只有包含 `Dart SDK version:` 的输出才写缓存，避免把“加载失败”这种瞬时状态钉死。

### 10.3 只对鸿蒙宿主生效

非 HarmonyOS 宿主保持上游格式 `<revision>:<FLUTTER_TOOL_ARGS>`，且不再每条命令多起一个
子 shell。`uname -s` 只在启动时取一次，存进 `OHOS_HOST_OS`。

> 缓存键的黄金法则：**失效条件必须和缓存生命周期绑定**。放在 SDK 目录里，比记时间戳可靠。

## 十一、SDK 与开关：三个静默失效

### 11.1 `--no-enable-impeller` 被忽略

旧模板的 `buildinfo.json5` 里没有 `enable_impeller` 字段，`setImpellerEnableFlag` 找不到就不写，
命令行开关等于没传。修复是 `appendIfMissing: true`，并且只在 value 非空时追加：

| 输入 | 旧行为 | 新行为 |
| --- | --- | --- |
| 字段不存在 | 静默忽略 | 追加并写入 |
| 字段为 `null` | 写入 `null`，嵌入层当 false | 不写，保持默认 |
| 字段为 `true/false` | 正常 | 正常 |

### 11.2 SDK 根目录与 API 表

两个问题：

- `sdkVersionMap` 是进程级全局表，Command Line Tools 26 的 `default` 会污染其它 SDK 的检索；
- `<sdk>/openharmony/toolchains/hdc` 的存在让 `<sdk>/default` 也被误判成合法根。

1.4.0 把 API 表改成**按 SDK 根索引**，并删掉自证兜底；`localOhosSdk` 会把从 hdc 路径推出的
CLT26 版本目录归一化到 `<sdk>`。

### 11.3 `engineDartBinary` 回落

`Artifact.engineDartBinary` 之前直接取 `dart-sdk`，在多 SDK 场景下可能拿到宿主 Dart。现在优先取
`dart-sdk-ohos/bin/dart`，不存在再回落，DDS、DevTools、AssetTransformer 的行为保持一致。

## 十二、发布 1.4.0 与真机验证

### 12.1 清单与挂载

两个清单文件全部指向 `3.50.0+ohos-1.4.0`：

```bash
grep -c '3.50.0+ohos-1.4.0' bin/internal/dart-sdk-url.ohos
# 11
grep -c '3.50.0+ohos-1.4.0' bin/internal/host-tools-url.ohos
# 7
```

上传时仍然遵守第 10 篇的规则：`create` 用字面量 `+`，`upload` 用 `%2B`，大文件加
`GC_TIMEOUT=600`。

### 12.2 18 个附件逐个校验

```bash
mkdir -p /tmp/ohos-1.4.0 && cd /tmp/ohos-1.4.0
BASE='https://atomgit.com/oh-flutter/flutter_flutter/releases/download/3.50.0+ohos-1.4.0'
curl -fL -O "$BASE/SHA256SUMS"
awk '{print $2}' SHA256SUMS | while read -r f; do
  curl -fL -o "$f" "$BASE/$f"
done
sha256sum -c SHA256SUMS
# 18 个 OK
```

再抽查直链是否可断点续传：

```bash
curl -s -o /dev/null -w '%{http_code}\n' -r 0-1023 \
  "$BASE/ohos-arm64-release-artifacts.zip"
# 206
```

### 12.3 验证结果

| 验证项 | 结果 |
| --- | --- |
| 全新 clone + bootstrap | 版本为 `3.50.0+ohos-1.4.0`，7 个引擎标记指向新 Release |
| 3 档 HAR | ELF64 aarch64，包含 9 个 windowing ETS 文件 |
| 18 个附件 | 重新下载并通过 `sha256sum -c`，18 个 URL 返回 206 |
| 新建工程 | `flutter create --platforms=ohos` + `flutter build hap --debug` 成功 |
| 模拟器启动 | 应用运行，`TargetPlatform.ohos` |
| 宿主工具 | 在鸿蒙 PC 上签名后可执行 |

## 十三、升级与回归

### 13.1 升级步骤

1. 切 tag 并让新 HAR 生效：

```bash
cd flutter_flutter
git fetch origin --tags
git checkout 3.50.0+ohos-1.4.0
flutter clean
flutter --version
```

2. 首次构建会下载新的 `ohos-arm64-artifacts.zip`：

```bash
flutter build hap --debug
```

3. 多窗口应用显式打开窗口能力：

```bash
flutter run -d ohos-local --enable-windowing
```

### 13.2 回归清单

| 项目 | 命令/动作 | 通过标准 |
| --- | --- | --- |
| 单窗口启动 | `flutter run` | 正常首帧 |
| 多窗口 | `--enable-windowing` | 主窗口 + 子窗口均可交互 |
| 尺寸约束 | 拖拽缩放 | 不小于 min，不大于 max |
| popup 定位 | 打开菜单/下拉 | 跟随锚点，不闪全屏 |
| 输入法 | 子窗口输入中文 | 无丢键、无 `No registered handler` |
| 点击穿透 | 另一窗口点击 | 后台 WebView 不响应 |
| GIF | 播放只循环一次的 GIF | 播完停止 |
| DevTools | Memory 面板 | 有内存曲线 |
| release AOT | `flutter build hap --release` | 不出现平台不匹配报错 |

> 升级到 1.4.0 不需要删除 `bin/cache/dart-sdk`：Dart 与 1.3.3 相同，只有 HAR 与宿主引擎工具变化。

## 十四、本篇踩坑记录

### 1. 复用 1.3.3 的 HAR

- **现象**：多窗口 API 编译通过，运行时没有窗口或直接崩。
- **原因**：OHOS embedder 的 C++ 与 ArkTS 都改了。
- **解决**：必须用 1.4.0 重建的三档 HAR，并清 ohpm 缓存。

### 2. 忘记 `--enable-windowing`

- **现象**：构造 `RegularWindowController` 抛 `UnsupportedError`。
- **原因**：窗口能力未开启。
- **解决**：`flutter run --enable-windowing`。

### 3. 用逻辑像素调 `setWindowLimits`

- **现象**：约束看起来只有一半或两倍。
- **原因**：OHOS 接口要物理像素。
- **解决**：乘 `densityPixels`，并单独处理装饰高度。

### 4. popup 每帧 resize

- **现象**：弹出层抖动、系统日志刷屏。
- **原因**：位置没变也调用 `resize/move`。
- **解决**：比较 `lastLeft/lastTop/lastWidth/lastHeight` 后再调。

### 5. 关子窗口把输入法带走

- **现象**：剩余窗口无法输入，日志 `No registered handler`。
- **原因**：引擎级单槽被 `destroy()` 清空。
- **解决**：注册栈 + `isActiveHandler` 守卫，非激活销毁不 hide。

### 6. 用 `pidof` 空输出判断应用退出

- **现象**：hdc 报错时 `flutter run` 误判启动失败。
- **原因**：探针失败与进程不存在混为一谈。
- **解决**：三态 `bool?`，只有“先活后死”才判退出。

### 7. 用过期的锁屏日志

- **现象**：屏幕已解锁仍提示锁屏。
- **原因**：hilog 缓冲区里有上一次运行的日志。
- **解决**：解析时间戳，只认 `aa start` 之后的记录。

### 8. 把 macOS 版 `gen_snapshot` 打进 HAP

- **现象**：release 构建成功，真机白屏。
- **原因**：宿主工件平台不对，运行时拒绝快照。
- **解决**：构建期校验 feature string 含 `ohos`；校验发布包 SHA256。

## 总结

`3.50.0+ohos-1.4.0` 是 3.50.0 线上第一次真正意义上的**桌面能力批次**：多窗口宿主按原型重构，
尺寸约束与 popup/tooltip 定位下沉原生，输入法从“单槽”升级为“按视图注册栈”，点击穿透用
`hover` 补上窗口归属；同时把 AOT 平台校验、锁屏诊断、`pidof` 三态、compilekey 缓存这些
长期存在的“玄学”问题收口。

到这里，鸿蒙 PC 上的 Flutter 已经从“能开发”走到“能当桌面应用用”。下一篇会继续跟踪 1.5.x
的窗口链与 DevTools 能力，把新的坑补进第 08 篇索引。

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！

---

**相关资源：**
- [开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)
- [Flutter OHOS 仓库](https://atomgit.com/oh-flutter/flutter_flutter)
- [3.50.0+ohos-1.4.0 Release](https://atomgit.com/oh-flutter/flutter_flutter/releases/tag/3.50.0+ohos-1.4.0)
- [3.50.0+ohos-1.3.3 Release](https://atomgit.com/oh-flutter/flutter_flutter/releases/tag/3.50.0+ohos-1.3.3)
- [HarmonyOS PC 开发文档](https://atomgit.com/oh-flutter/flutter_flutter/blob/oh-3.50-dev/docs/ohos-pc-development.md)
- [GitCode 镜像](https://gitcode.com/oh-flutter/flutter_flutter)
- [Flutter 桌面支持](https://docs.flutter.dev/platform-integration/desktop)
- [DevTools 内存分析](https://docs.flutter.dev/tools/devtools/memory)
- [bm 工具文档](https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/bm-tool.md)
- 上一篇：[热重载、JIT 与 1.3.3 宿主修复批次](/2026/11/18/ohos-pc-flutter-10/)
- 系列目录：[《在鸿蒙PC上进行Flutter开发》](/2026/11/18/ohos-pc-flutter-01/)
