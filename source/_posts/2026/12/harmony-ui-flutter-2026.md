---
title: "【2026鸿蒙创新实践实录】用 Flutter 实现鸿蒙 7 沉浸光感，返回键怎么失效了？"
date: 2026-12-29 23:39:41
permalink: 2026/12/29/harmony-ui-flutter-2026/
author: 少湖
tags:
  - 鸿蒙
  - Flutter
  - HarmonyOS 7
  - harmony_ui
  - 2026鸿蒙创新实践实录
  - 鸿蒙新能力我做出了啥
  - 鸿蒙给了我什么新想法
categories:
  - 鸿蒙
  - Flutter
description: "给读书笔记加上鸿蒙 7 的沉浸光感，列表只滚动了 1 个逻辑像素，返回键和加号就都点不动了。把遮罩改成全透明，怎么还不行？结合 harmony_ui 的源码和 Flutter 测试，看看这两个按钮究竟被谁挡住了。"
cover: https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/07-harmony-ui.jpg
---

## 前言

12 月 26 日，有小伙伴在 GitHub 上给 [harmony_ui](https://atomgit.com/oh-flutter/harmony_ui) 提了个 [Issue](https://github.com/shaohushuo/harmony_ui/issues/7)，大意是给标题栏设置了滚动模糊效果以后，标题栏上的按钮点击失效了。

这个问题有点意思。
假如你拿到工程，运行，打开页面，点击左上角返回，页面关掉了。
再打开，点击右上角的加号，也可以正常响应。
单就这两个按钮而言，估计你检查半天也检查不出什么问题来。

中间少了一步，**把列表往上滑一下**。

更有意思的是，把列表拉回到顶部，两个按钮又都好使了。

![旧版标题栏上滑后的读书笔记页面](https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/16-title-before.png)

*把原来那段代码换回来，列表往上滚动 40 个逻辑像素。注意左上角的返回键和右上角的加号。*

大家好，我是[少湖](https://blog.shaohushuo.com/)，独立开发者，华为开发者专家（HDE）。
之前在[开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net/)分享过不少 Flutter 三方库鸿蒙化的文章。
今年自己也动手写了套 Flutter 组件，取名 harmony_ui。
趁着年底，结合这个 Issue，和大家聊聊在 Flutter 中如何实现 HarmonyOS 7 的沉浸光感效果。

![杭州开放原子技术沙龙现场交流](https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/13-salon.jpg)

*2026 年 10 月 24 日，杭州开放原子技术沙龙。当天分享的是 Rust 与开源鸿蒙融合实践，图为分享结束后在台下交流。*

## 一、Flutter 也需要一套鸿蒙风格的组件

熟悉 Flutter 的小伙伴应该知道，使用 Flutter 开发 Android 应用，可以直接使用 Material 组件，开发 iOS 应用，还有一套 Cupertino 组件可供选择。
使用鸿蒙化的 Flutter SDK 创建一个工程，运行到鸿蒙手机上，默认使用的仍然是 Material 组件。

以左上角的返回按钮为例，假如仅仅是图标不一样，替换一个 Icon 即可。
至于标题栏，页面刚打开是什么样子，列表滚动到标题栏下方又是什么样子，搜索框是跟随列表滚走，还是一直悬浮在顶部，单单换个图标就无能为力了。

![harmony_ui 首页与岛屿散步示例](https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/07-harmony-ui.jpg)

*[harmony_ui 在线体验](https://harmonyui.shaohushuo.com/)，图中是「岛屿散步」示例。*

参照鸿蒙的控件概览，我把 6 类 42 个控件分别做了示例。
做完单个控件以后，又参照华为的[沉浸光感典型场景](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/arkts-immersive-light-sample)，将这些控件组合起来，做了[两个可以实际操作的页面](https://atomgit.com/oh-flutter/harmony_ui/blob/main/doc/visual/OFFICIAL.md)。

- 探索页面，往上滑动，搜索框逐渐收起，分类保留。
- 游戏页面，往上滑动，封面跟着列表滚走，封面下方的分类上移到标题栏处停下来。

第二个页面有个细节，假如将分类横向滑到最后一项，选中，再向上滑动列表，分类吸顶以后，刚选中的那一项应该还在原来的横向位置。
实现的时候，直接移动原来的组件即可，省得再创建一个，连同滚动位置、选中项一起同步。

## 二、拿墨米阅读举个例子

今年我有两款应用上架了华为应用市场，一款叫笔迹心理，另外一款叫墨米阅读。

![笔迹心理与墨米阅读应用界面](https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/03-apps.png)

*左边是笔迹心理，右边是墨米阅读。*

墨米阅读可以导入本地电子书，划线、做笔记。
平时看技术书，看到一段代码，划个线，顺便写两句注释。
过一段时间再来翻，多半是想找上次自己写的那两句话。
假如一本书做了几十条笔记，可以把其中几条标记一下，下次只看做过标记的笔记。

为了方便演示，这里另外写了个 Flutter Demo，省去电子书的导入、解析、存储等操作，只保留书籍详情和读书笔记两个页面。
后面用到的读书笔记截图均来自这个 Demo。

### 2.1 先把需求描述清楚

以前写这种示例，我一般会先创建一个 StatefulWidget，定义一个 List，准备几条测试数据。
今年做了个[鸿蒙 Flutter 开发专家 Skill](https://atomgit.com/zacksleo/flutter-ohos-expert-agent)，经常要考虑一个问题，平时自己动手写，顺手就处理掉的事情，交给 AI，应该怎么描述？

![11 月 13 日分享 AI 辅助 Flutter 鸿蒙化开发](https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/09-ai-live.png)

*2026 年 11 月 13 日，线上分享 AI 赋能开源鸿蒙 Flutter 开发全流程。*

这次也请 AI 帮忙写了个例子。譬如添加笔记这个功能，需求可以这样描述。

> Flutter 工程已经引入 harmony_ui。从书籍详情进入读书笔记，可以在全部笔记和已标记之间切换。点击右上角的加号添加笔记，空白内容不能保存。在已标记页面添加一条普通笔记，保存以后要能看到刚刚添加的内容。

最后一句看起来有点多余，实际上还真有必要。
新添加的笔记默认没有标记。
假如原来选中的是“已标记”，插入数据，刷新列表，刚才添加的笔记到哪里去了？

### 2.2 添加笔记

示例中保存以后，切换到全部笔记，将新记录插入到第一条，然后回到列表顶部。

```dart
if (text == null || text.isEmpty || !mounted) return;
setState(() {
  widget.notes.insert(0, (text: text, marked: false));
  selected = 0;
});
if (scroll.hasClients) scroll.jumpTo(0);
```

![Flutter 读书笔记示例初始页面](https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/15-notes.png)

*示例中的书名用的是《鸿蒙 Flutter 开发实战》。下面几条笔记是为演示准备的测试数据。*

接下来给这个页面增加鸿蒙的**沉浸光感**效果。
这里还有个问题，既然是 Flutter 自己绘制界面，怎么知道鸿蒙设备支不支持沉浸光感呢？

## 三、获取鸿蒙设备的材质能力

### 3.1 ArkTS 侧

查看 harmony_ui 的鸿蒙工程，找到 [HarmonyFoldPlugin.ets](https://atomgit.com/oh-flutter/harmony_ui/blob/main/ohos/src/main/ets/HarmonyFoldPlugin.ets)。
从名字上看，这是个处理折叠屏的插件，查询材质能力的方法目前也放在这里。

引入 ArkUI 中的 `uiMaterial`，相关代码如下。

```typescript
import { uiMaterial } from '@kit.ArkUI';
```

```typescript
const supported = uiMaterial.isImmersiveMaterialSupported();
const enabled = uiMaterial.getMaterialInfo().state !==
  uiMaterial.MaterialState.DISABLE;
const low = supported && uiMaterial.getGlobalMaterialLevel()
  === uiMaterial.MaterialLevel.SMOOTH;
result.success([supported, enabled, low]);
```

三个布尔值分别表示什么呢？

| 返回值 | 含义 |
| --- | --- |
| supported | 设备是否支持沉浸材质 |
| enabled | 应用的材质配置有无被明确禁用，未禁用时为 true |
| low | 支持沉浸材质，且当前材质档位为流畅优先 |

### 3.2 Flutter 侧

原生侧通过 **MethodChannel** 返回结果。
使用组件库的小伙伴，直接调用 [readOhosMaterialCapabilities](https://atomgit.com/oh-flutter/harmony_ui/blob/main/lib/src/motion/ohos_motion_scope.dart) 即可。

```dart
final info = await readOhosMaterialCapabilities();
```

返回值允许为空。
举例来说，我们在 Mac 上跑 Flutter 测试，压根没有鸿蒙宿主，自然也就获取不到上述信息。
把这种情况和设备明确返回不支持混为一谈，在电脑上开发调试的时候，就看不到正常的光感效果了。

```dart
OhosLightStrength strengthFor(OhosMaterialCapabilities? info) {
  if (info == null) return OhosLightStrength.balanced;
  return info.supported && info.enabled && !info.lowPower
      ? OhosLightStrength.balanced
      : OhosLightStrength.weak;
}
```

这是本例的处理方式。
将返回的强度传给 `OhosMotionScope`，应用回到前台再查询一次。
这里用到的是鸿蒙 API 26 的材质能力查询接口，分类按钮上的高光、背景模糊等效果，仍然由 Flutter 绘制。

## 四、给分类按钮增加沉浸光感

### 4.1 OhosChipGroup

上图中“全部笔记”和“已标记”使用的是同一个 `OhosChipGroup`。
已有的分类组件，增加一个参数 **lightMaterial** 即可。
省略间距等配置，代码如下。

```dart
OhosChipGroup(
  lightMaterial: true,
  selectedIndex: selected,
  onSelected: (i) => setState(() => selected = i),
  items: const [
    OhosChipItem(label: Text('全部笔记')),
    OhosChipItem(label: Text('已标记')),
  ],
)
```

### 4.2 OhosLightMaterial

如果在整个 `OhosChipGroup` 外面包一层光感材质，两个按钮中间的空隙也会连成一片。
实际处理的时候，每个操作块单独绘制，各自处理按下、松开等操作。

[OhosLightMaterial](https://atomgit.com/oh-flutter/harmony_ui/blob/main/lib/src/widgets/ohos_light_material.dart) 提供了五档材质。
打开[沉浸光感示例](https://harmonyui.shaohushuo.com/#light)，用鼠标在图片上移动一下，比较容易看出区别。

顺便提一下，前面提到的流畅优先、这里的材质厚度，以及应用中设置的光感强弱，是三回事。
譬如刚才的 `weak`，在当前实现中会减弱光晕、边缘高光，关闭漫射，背景模糊仍然可以保留。

## 五、列表滚动，标题栏跟着变化

前面给分类按钮设置了 `lightMaterial`，标题栏是不是也设置一下这个属性就可以了呢？

`OhosAppBar` 也有这个属性，另外还有一个 `scrollEffect`，用于处理滚动过程中的变化。为了复现开头的问题，这个页面的标题栏单独使用 `scrollEffect`，没有叠加常驻的光感材质。

读书笔记这个页面，标题栏固定在顶部，列表在标题栏下面滚动。
先看一下两个组件的位置关系。

```text
Stack
├── ListView
└── Positioned
    └── OhosAppBar
        ├── 返回按钮
        ├── 读书笔记
        └── 添加按钮
```

给 ListView 和 OhosAppBar 传入**同一个 ScrollController**，将滚动效果设置成 `gradientBlur`。

```dart
OhosAppBar(
  title: const Text('读书笔记'),
  backgroundColor: Colors.transparent,
  scrollController: scroll,
  scrollEffect: const OhosAppBarScrollEffectOptions(
    effect: OhosAppBarScrollEffectType.gradientBlur,
  ),
  actions: [
    OhosIconButton(
      icon: const Icon(Icons.add),
      onPressed: addNote,
    ),
  ],
)
```

这里没有设置 `leading`，由于是从上一个页面跳转过来的，组件会自动添加返回按钮。
右侧的加号则是我们自己加上去的，回调方法也是自己写的。

两个按钮，一个自动生成，一个手动添加，偏偏滚动以后同时失效。
现在再回过头来看文章开头的截图，会发现连中间“读书笔记”几个字的颜色也变浅了。

## 六、返回键怎么失效了

### 6.1 看一下原来的代码

找到 `OhosAppBar` 中处理滚动效果的 `_ScrollEffectBar`，查看[修改前的实现](https://atomgit.com/oh-flutter/harmony_ui/blob/45de516f10dd2e738b726913ba43858f3b8b42e4/lib/src/widgets/ohos_app_bar.dart)。
分类按钮的光感先留着不动，单看标题栏里这段判断。

```dart
final double t = _progress;
if (t <= 0) {
  return child!;
}
```

这也就解释了为什么刚进页面，两个按钮都是好的。
此时还没有滚动，直接把原来的标题栏返回了。
往上滑动，`commonBlur` 和 `gradientBlur` 进入下面这段逻辑，省略外围的 ClipRect。

```dart
Stack(
  children: <Widget>[
    Positioned.fill(
      child: BackdropFilter(
        filter: ui.ImageFilter.blur(sigmaX: sigma, sigmaY: sigma),
        child: const SizedBox.expand(),
      ),
    ),
    child!,
    Positioned.fill(
      child: ColoredBox(
        color: Colors.white.withValues(
          alpha: 0.20 + 0.30 * eased,
        ),
      ),
    ),
  ],
)
```

`child!` 就是标题栏，包括返回键、标题、加号。
为了让模糊后的背景再白一点，在上面叠加了一个半透明的白色色块。
问题就出在“上面”这两个字。
本意是放在模糊背景的上面，结果放在了整个标题栏的上面。

这个例子中，列表滚动 20 个逻辑像素，`eased` 就到了 1。算一下，白色遮罩的 alpha 值为 0.20 + 0.30，正好是 0.5。难怪“读书笔记”几个字也跟着变浅了。

### 6.2 改成透明的试试

那好办，先把上面的颜色换一下。

```dart
child: const ColoredBox(color: Colors.transparent),
```

再往上滑一下，标题的颜色正常了。点一下返回，没反应。再点一下加号，还是没反应。

这个 `ColoredBox` 连个 `onTap` 都没有，怎么还会影响下面的按钮呢？

在 Flutter 源码的 `basic.dart` 中找到 `_RenderColoredBox`，看一下它的构造方法。

```dart
_RenderColoredBox({required Color color})
  : _color = color,
    super(behavior: HitTestBehavior.opaque);
```

`Colors.transparent` 管的是画什么颜色。至于手指点下去能不能点到下面的按钮，还得看这里的 `HitTestBehavior.opaque`。
`Stack` 先从最后画上去的子组件开始做命中测试。这个色块又是用 `Positioned.fill` 铺满的，点左边、点右边，点到的都是它。

反过来，把颜色改回去，只给 `ColoredBox` 包一层 `IgnorePointer`，两个按钮都能点了，“读书笔记”几个字又变浅了。

### 6.3 调整一下绘制顺序

既然白色是加给背景的，干脆将模糊、颜色、渐变一起处理完，最后再绘制标题栏的内容。

以下是[现在的处理方式](https://atomgit.com/oh-flutter/harmony_ui/blob/main/lib/src/widgets/ohos_app_bar.dart)，省略分割线部分。

```dart
Stack(
  fit: StackFit.passthrough,
  clipBehavior: Clip.none,
  children: [
    Positioned.fill(
      bottom: -tail,
      child: IgnorePointer(child: background),
    ),
    child!,
  ],
)
```

这里的 `tail` 是渐变延伸到标题栏下方的距离。
假如为了增加这段渐变，直接把标题栏的高度增加 32，标题栏本身占用的空间也跟着增加了。
使用 `Positioned.fill`，只让背景多画出来一截即可。

![调整后的读书笔记标题栏](https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/17-title-after.png)

*仍然向上滚动 40 个逻辑像素。书名逐渐隐到标题栏下方，「读书笔记」四个字和左右两个按钮保持原色。*

有兴趣的小伙伴可以对照文章开头的截图。
上面有两行字，一行是书名，一行是页面标题。
原本想让书名逐渐淡出去，结果先把标题给淡出去了。

## 七、怎么测试一个返回键

### 7.1 往上滑多少合适

如果只写下面这一行断言，原来的代码也可以通过测试。

```dart
expect(find.byIcon(Icons.add), findsOneWidget);
```

加号一直都在，肉眼也能看见。我把读书笔记的例子复制了一份，只替换 `_ScrollEffectBar` 这一个类。给列表指定一个滚动位置，再用 `hitTestable()` 看看能不能点到这两个按钮。

```dart
final scroll = t.widget<ListView>(find.byType(ListView)).controller!;
scroll.jumpTo(40);
await t.pumpAndSettle();

final back = find.byIcon(Icons.arrow_back_rounded);
final add = find.byIcon(Icons.add);
expect(back.hitTestable(), findsOneWidget);
expect(add.hitTestable(), findsOneWidget);
```

| 列表滚动距离 | 原来的返回键、加号 | 0.6.5 的返回键、加号 |
| ---: | --- | --- |
| 0 | 均能点到 | 均能点到 |
| 1 | 均点不到 | 均能点到 |
| 10 | 均点不到 | 均能点到 |
| 20 | 均点不到 | 均能点到 |
| 40 | 均点不到 | 均能点到 |
| 92 | 均点不到 | 均能点到 |
| 回到 0 | 均能点到 | 均能点到 |

前面两张截图，列表都滚动了 40 个逻辑像素。其实，**只要滚动 1 个逻辑像素就能重现**。

翻一下 `OhosAppBarScrollEffectOptions` 的构造方法，`blurEffectiveStartOffset` 默认是 0，`blurEffectiveEndOffset` 是 20。滚动 1 个逻辑像素，`_ScrollEffectBar` 中的进度就到了 1/20。模糊效果还没怎么看出来，那个铺满标题栏的 `ColoredBox` 倒是已经加上去了。

### 7.2 保存以后，再滑一下

换回 0.6.5，点击右上角的加号，输入一条笔记。

![滚动列表以后点击加号添加笔记](https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/18-add-note.png)

*截图中的笔记就写了一句话，列表滑上去以后，再点一下返回键。*

添加一条笔记，点保存，再点返回，回到了书籍详情页。这样一来，返回按钮的测试是不是就可以通过了呢？

再看一下本文 2.2 节，保存笔记的时候，最后一行代码写的是什么？

```dart
if (scroll.hasClients) scroll.jumpTo(0);
```

好不容易把列表滑上去了，点了一下保存，又给滑回来了。此时滚动距离是 0，拿文章开头那段有问题的代码来测，返回键也能点。

所以，在测试返回按钮之前，还得再滑一次。下面是读书笔记 Demo 中的几行测试代码。

```dart
scroll.jumpTo(40);
await t.pumpAndSettle();
await t.tap(find.byIcon(Icons.arrow_back_rounded));
await t.pumpAndSettle();
expect(find.text('查看笔记'), findsOneWidget);
```

“查看笔记”是书籍详情页上的按钮。回到详情页，再点进去，刚添加的笔记还在。

到这里，返回键和加号的点击处理方法，一行代码都没改。

### 7.3 再看一下标题颜色

怎么知道标题的颜色有没有变化呢？
用“读书笔记”四个字去取色，选中的位置刚好是两个字中间的空白，取到的很可能就是背景色。

在[组件库的测试用例](https://atomgit.com/oh-flutter/harmony_ui/blob/main/test/interaction_motion_test.dart)中，索性将标题换成一个宽 32、高 16 的黑色方块，滚动以后，读取方块正中间一个像素的颜色。

```dart
expect(pixel, 0x000000ff);
```

顺便提一下，这里读的是图片中的 RGBA 数据，最后两位 ff 表示不透明。
平时在 Flutter 里写黑色使用的 `Color(0xff000000)`，透明度在前面。

### 7.4 给 AI 补充一个测试用例

给 AI 一张读书笔记的截图，页面倒是很容易做出来。
单从截图上，很难看出我是在全部笔记里添加的，还是在已标记里添加的。
前面给需求补了一句话，这里索性也给 AI 补充一下操作步骤，让它把这个过程写成一个测试用例。

1. 进入“已标记”，上滑列表，点击加号，输入几个空格，保存按钮应该不可用。
2. 输入正常内容，保存，检查是否切换到“全部笔记”，列表是否回到顶部，刚才输入的文字是否显示在列表顶部。
3. 再切换到“已标记”，这条新笔记又应该消失。

同一条笔记，第二步要能找到，第三步又得找不到。

| 本次运行的 Flutter 测试 | 结果 | 检查的部分 |
| --- | ---: | --- |
| 读书笔记 Demo | 4 项通过 | 材质档位选择、筛选、新增、返回，含 360、840 两种窗口宽度 |
| harmony_ui 组件库 | 29 项通过 | 指定的三个测试文件，涉及标题栏、光感、按压和点光源等 |

上面是这次在 Mac 上运行 Flutter 测试的结果。
鸿蒙系统返回什么材质档位，还需要在具体设备上查询。
本文的截图中，读书笔记页面是 Flutter 测试环境下实际绘制的，笔记暂时保存在内存中。

## 八、换个设备试试

### 8.1 墨水屏

做阅读类应用，除了浅色、深色主题，我还比较关心墨水屏上的显示效果。

![阅读显示在浅色、深色、墨水屏和深色墨水屏主题下的对比](https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/08-reading.jpg)

*这是 harmony_ui 的阅读设置示例。从左到右依次为浅色、深色、墨水屏、深色墨水屏。*

以刚才的两个分类按钮为例，在彩屏上，选中的一项是蓝色，另外一项可以隐约看到下面的底色。
换成墨水屏，模糊、光晕都去掉，选中哪一项还得看得出来。

因此，即使调用的时候传了 `lightMaterial: true`，墨水屏主题下也不额外绘制这层材质。
这个判断放在组件内部，使用组件的地方就不用再写一次了。

### 8.2 鸿蒙电脑

在手机上点一下返回，从笔记列表回到书籍详情。换成鸿蒙电脑，窗口足够宽，能不能把这两个页面放到一起呢？

![harmony_ui 中同一份项目资料的手机和电脑布局](https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/08b-workspace.jpg)

*[多设备体验馆](https://harmonyui.shaohushuo.com/lab.html)中的项目资料示例，左边是手机，右边是电脑。*

如果把图中的项目资料换成书架，左边选择一本书，中间列出这本书的笔记，右边显示笔记所在的原文。
查阅技术资料的时候，点一下笔记就能对照前后几段代码，不用在笔记列表和原文之间来回切换。
这个想法可以用在墨米阅读里，本文的 Demo 只实现了单栏列表。

## 九、如何运行示例

在已有 Flutter 工程的 `pubspec.yaml` 中添加依赖。
本文使用的是 [0.6.5](https://pub.dev/packages/harmony_ui/versions/0.6.5)，最低要求 Flutter 3.35、Dart 3.9.2。

```yaml
dependencies:
  flutter:
    sdk: flutter
  harmony_ui: 0.6.5
```

如果只想看标题栏的交互，把上面提到的 ListView 和 OhosAppBar 放在一个页面即可。
0.6.5 已经修复了这个问题。要对照旧版，可以在组件库的副本中换回第六节的旧版 `_ScrollEffectBar`。另外还有几点需要注意。

1. 将 `OhosTheme` 放在 MaterialApp 外层，保证从书籍详情跳转到笔记页面以后，仍然可以获取到主题。
2. 列表中多放几条数据，至少要能滚动。只有一两条笔记，页面一屏就显示完了，想重现这个问题还真不容易。
3. 用 `Navigator.push` 打开笔记页面，才有上一个页面可供返回。

另外，想直接看组件库里的完整示例，可以下载 [harmony_ui 源码](https://atomgit.com/oh-flutter/harmony_ui)，在仓库根目录下执行以下命令。

```bash
flutter pub get
flutter test test/interaction_motion_test.dart
cd example
flutter pub get
flutter run
```

进入组件画廊，打开「官方案例」，可以操作前面提到的探索和游戏两个页面。
没有开发环境的也可以打开[在线组件画廊](https://harmonyui.shaohushuo.com/demo/)体验。

## 总结

前面演示的时候，书名用的是《鸿蒙 Flutter 开发实战》。
写了这么多年博客，今年终于有一本自己参与编写的技术书可以拿来做例子了。

![电子工业出版社出版的鸿蒙 Flutter 开发实战](https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/02-book.jpg)

*《鸿蒙 Flutter 开发实战》，电子工业出版社，2026 年。副主编一栏的李俊伟就是我。*

书出版以后，销量还不错，感谢几位一起编写本书的老师，也感谢购买本书的小伙伴。

用自己写的组件，给自己参与编写的书做了个读书笔记的例子，倒也蛮有意思。

至于开头那个问题，使用老版本的小伙伴可以先升级到 0.6.5 试试。

前面在输入框里写的那条笔记，倒是可以留着。

**列表滑上去以后，再点一下返回键。**

## 附录　在鸿蒙 PC 上进行 Flutter 开发

读书笔记的截图里，第一条笔记提到了一个设备名 `ohos-local`。有的小伙伴可能会问，这个设备是哪儿来的？

去年写[《鸿蒙 Flutter 实战》第一篇](https://blog.shaohushuo.com/2025/06/05/鸿蒙Flutter实战/01-搭建开发环境/)，搭建开发环境分 Mac、Windows 两种情况，Mac 后面还特意加了个“推荐”。今年买了台鸿蒙版的华为 MateBook，翻出自己写的教程，倒是先用不上了。

今年，我在 [oh-flutter](https://atomgit.com/oh-flutter/flutter_flutter) 社区**率先将 Flutter 开发工具链适配到了鸿蒙 PC**，也做了 DevEco Code 的适配。写代码、编译、签名、安装、调试，都在这台 MateBook 上完成。

当时执行 `hdc list targets`，结果是 `[Empty]`。电脑上没接手机，当然是空的。问题是，我要调试的恰好就是这台电脑。

于是给 Flutter [增加了一台本机设备](https://atomgit.com/oh-flutter/flutter_flutter/commit/61d4e6302eed9576d3e29c11b1fc8f59f7134d13)，取名 `ohos-local`。配置好签名以后，执行以下命令即可。

```bash
flutter run -d ohos-local
```

![鸿蒙 PC 上使用 ohos-local 运行 Flutter 默认计数器](https://api.atomgit.com/api/v5/repos/zacksleo/images/raw/harmony-ui-flutter-2026/01-flutter-pc.png)

*当时用来验证的 Flutter 默认计数器，在 MateBook 上编译，直接安装到这台 MateBook 上运行。*

至于[如何在鸿蒙电脑上跑 Widget 测试](https://blog.shaohushuo.com/2026/11/18/ohos-pc-flutter-09/)，以及[修改了代码，热重载怎么没反应](https://blog.shaohushuo.com/2026/11/18/ohos-pc-flutter-10/)，之前分别写过文章。前前后后写了 11 篇，整理在[《在鸿蒙PC上进行Flutter开发》](https://blog.shaohushuo.com/tags/在鸿蒙PC上进行Flutter开发/)专栏里。

---

**相关资源**

- [harmony_ui 源码](https://atomgit.com/oh-flutter/harmony_ui) · [pub.dev 0.6.5](https://pub.dev/packages/harmony_ui/versions/0.6.5) · [Issue #7](https://github.com/shaohushuo/harmony_ui/issues/7)
- [Flutter 实现的沉浸光感示例](https://atomgit.com/oh-flutter/harmony_ui/blob/main/example/lib/official/immersive_sample.dart) · [鸿蒙 Flutter 开发专家 Skill](https://atomgit.com/zacksleo/flutter-ohos-expert-agent)
- [组件使用指南](https://atomgit.com/oh-flutter/harmony_ui/blob/main/doc/GUIDE.md) · [多设备体验馆](https://harmonyui.shaohushuo.com/lab.html)

本文首发于 [CSDN「2026 鸿蒙创新实践实录」](https://blog.csdn.net/zackslee/article/details/173252683)。
