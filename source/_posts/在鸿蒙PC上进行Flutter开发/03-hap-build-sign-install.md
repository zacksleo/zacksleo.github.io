---
title: 在鸿蒙PC上进行Flutter开发：HAP 构建、签名、安装与日常开发
date: 2026-11-18 08:21:00
tags: [HarmonyOS, Flutter, 在鸿蒙PC上进行Flutter开发]
categories: [鸿蒙, Flutter, 在鸿蒙PC上进行Flutter开发]
author: 少湖
cover: https://blog.shaohushuo.com/images/flutter-ohos.jpg
permalink: /2026/11/18/ohos-pc-flutter-03/
---

## 前言

欢迎加入[开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)。

前两篇解决了“工具链能跑”和“本机能被识别”的问题。这一篇进入应用开发者的主路径：
**把 Flutter 工程打成 HAP、签名、安装到本机、热重载、截图、看日志**。

HAP 构建看起来只是 `flutter build hap` 一条命令，但它背后串起了 hvigor、ohpm、OHOS SDK
和 AGC 签名四套东西。任何一环没对齐，报错都不会直接告诉你“是签名问题”。

这一篇会把整条链路拆开讲，并把真实踩过的坑放在最后。

## 一、HAP 构建链路

一次 `flutter build hap --debug` 的链路大致是：

```text
flutter build hap
  └─ flutter_tools（签名 AOT 快照）
      ├─ frontend_server_aot        # 生成 kernel
      ├─ 生成 ohos 工程（ohos/）
      └─ hvigorw assembleHap
          ├─ ohpm 解析依赖
          ├─ OHOS SDK 编译 ArkTS / 打包资源
          └─ 签名 → entry-default-signed.hap
```

产物默认在：

```text
build/ohos/hap/entry-default-signed.hap
```

先跑一次 debug：

```bash
flutter build hap --debug
```

如果这一步能过，说明 hvigor、ohpm、SDK 与签名基本就绪。

## 二、签名配置

### 2.1 AGC 浏览器登录

首次构建或首次配置签名时，DevEco / hvigor 会弹出浏览器，要求登录华为 AGC：

1. 终端提示打开一个 URL；
2. 浏览器登录华为开发者账号；
3. 授权后回到终端继续。

这一步很容易被误认为“构建卡死”。如果终端长时间没有输出，先看看是不是浏览器窗口被挡住。

### 2.2 P12 / CSR / 证书 / profile

签名完成后，相关文件通常在：

```text
~/.ohos/config/
```

包括：

| 文件 | 作用 |
| --- | --- |
| `*.p12` | 私钥与证书容器 |
| `*.csr` | 证书签名请求 |
| `*.cer` | 签名证书 |
| `*.p7b` | Provisioning Profile |
| `build-profile.json5` | 工程侧签名配置 |

`build-profile.json5` 里会写入 default 签名配置，例如：

```json5
{
  "app": {
    "signingConfigs": [
      {
        "name": "default",
        "type": "HarmonyOS",
        "material": {
          "certpath": "~/.ohos/config/default.cer",
          "storePassword": "0000",
          "keyAlias": "debugKey",
          "keyPassword": "0000",
          "profile": "~/.ohos/config/default.p7b",
          "signAlg": "SHA256withECDSA",
          "storeFile": "~/.ohos/config/default.p12"
        }
      }
    ]
  }
}
```

> 签名文件属于敏感信息，不要提交到仓库；团队协作时用 CI 注入或每人本地生成。

### 2.3 build-profile.json5

一个最小的 OHOS 工程通常包含：

```text
ohos/
├── AppScope/
│   └── app.json5
├── entry/
│   ├── src/main/
│   └── build-profile.json5
├── build-profile.json5
└── oh-package.json5
```

`oh-package.json5` 里会声明 Flutter 引擎 har 依赖：

```json5
{
  "name": "entry",
  "version": "1.0.0",
  "dependencies": {
    "@ohos/flutter_ohos": "file:./har/flutter.har"
  }
}
```

实际依赖路径由 flutter_tools 生成，不要手改。

## 三、flutter build hap 的三种模式

| 模式 | 命令 | 产物特点 | 用途 |
| --- | --- | --- | --- |
| debug | `flutter build hap --debug` | JIT kernel，体积大，可热重载 | 日常开发 |
| profile | `flutter build hap --profile` | AOT，保留部分调试能力 | 性能分析 |
| release | `flutter build hap --release` | AOT + 优化，体积小 | 发布 |

三种模式的命令：

```bash
flutter build hap --debug
flutter build hap --profile
flutter build hap --release
```

debug 模式支持热重载；profile / release 是 AOT 快照，不能热重载。

> release 与 profile 的 AOT 细节见第 04 篇；Impeller 黑屏修复见第 05 篇。

## 四、安装到本机

### 4.1 hdc file send

先通过 hdc 把 HAP 推到设备：

```bash
HDC="$HOME/command-line-tools/sdk/default/openharmony/toolchains/hdc"
$HDC file send build/ohos/hap/entry-default-signed.hap /data/local/tmp/demo/entry.hap
```

也可以直接让 Flutter 安装：

```bash
flutter install -d ohos-local
```

### 4.2 bm install 的 uid 限制

这是鸿蒙 PC 上最容易踩的坑之一：

```bash
$ bm install -p /data/local/tmp/demo -r
# 可能被拒绝
```

原因不是开发者模式没开，而是 **普通终端进程带有 HAP token，bundle manager 只接受来自
hdc shell（uid 2000）或系统服务的安装请求**。

正确姿势是走无线调试的 hdc 通道：

```bash
PORT="$(param get persist.hdc.port)"
$HDC tconn "127.0.0.1:$PORT"
$HDC shell "bm install -p /data/local/tmp/demo -r"
```

`flutter install -d ohos-local` 内部已经处理了这条路径。

### 4.3 aa start 与 bundle name

安装后启动 Ability：

```bash
BUNDLE="com.example.flutter_ohos_demo"
$HDC shell "aa start -a EntryAbility -b $BUNDLE"
```

bundle name 在 `AppScope/app.json5` 或 `entry/src/main/module.json5` 里：

```json5
{
  "app": {
    "bundleName": "com.example.flutter_ohos_demo"
  }
}
```

如果启动的不是新包，先确认 bundle name 与安装时一致，再考虑覆盖安装参数。

## 五、热重载与热重启

debug 模式下：

```bash
flutter run -d ohos-local
```

终端里：

```text
r  Reloaded 1 of 2 libraries in 123ms.
R  Restarting application.
q  Quit
```

- `r`：热重载，保留状态；
- `R`：热重启，重置状态；
- `q`：退出并结束会话。

热重载依赖 VM Service。终端出现下面这行才算真正就绪：

```text
A Dart VM Service on HarmonyOS local is available at: http://127.0.0.1:xxxxx/
```

> 如果只看到 `Syncing files` 而没有 VM Service，通常是应用启动失败或窗口被销毁。

### 5.1 热重载失败排查

按 `r` 没有反应时，按下面顺序排查：

1. 终端是否出现 `A Dart VM Service ... is available at`；
2. `flutter devices` 是否仍然能看到 `ohos-local`；
3. 应用窗口是否被锁屏销毁；
4. hilog 是否出现 `CreateRootIsolate failed` 或 `Snapshot not compatible`。

```bash
flutter devices
hdc shell "hilog -x" | grep -E "CreateRootIsolate|Snapshot not compatible|first-frame" | tail -20
```

如果 VM Service 地址出现但 `r` 无效，通常是应用已经崩溃、只是终端还连着；
先 `q` 退出，再重新 `flutter run`。

## 六、截图与日志

### 6.1 flutter screenshot

Flutter 自带的截图命令：

```bash
flutter screenshot -d ohos-local -o /tmp/shot.png
```

它内部会通过 hdc 调用 `snapshot_display`，再 `hdc file recv` 拉回本地。默认分辨率通常是
2880×1920 或设备实际分辨率。

![Flutter Demo 在鸿蒙 PC 上的运行截图](/images/ohos-pc/app-running.png)

上图就是通过真机运行后截取的 Flutter Demo 窗口，可作为“应用确实跑起来”的证据。

### 6.2 hilog 精确过滤

查看应用日志：

```bash
hdc shell "hilog -x" | grep -E "flutter|Flutter|first-frame|Swapchain" | tail -50
```

注意一个真实踩过的坑：用 `grep "E/flutter"` 会误命中 bundle 名里的
`com.example.xxx_release/Flutter`，因为 `release/Flutter` 包含 `e/Flutter`。

更稳的方式是按 PID：

```bash
PID="$(hdc shell "pidof $BUNDLE" | tr -d '\r')"
hdc shell "hilog -x" | grep -w "$PID" | tail -50
```

## 七、const_finder 与图标 tree-shaking

release / profile 默认会开启 `--tree-shake-icons`。它依赖 `const_finder`，而宿主的
`const_finder` 可能与 3.50 kernel 的 SDK hash 不兼容。

旧版本上的表现：

```text
Error: ConstFinder failed: ...
```

临时绕过：

```bash
flutter build hap --release --no-tree-shake-icons
```

在 `3.50.0+ohos-1.3.0` 里，flutter_tools 已经改成 **宿主缺少 `const_finder` 时自动跳过
tree-shaking**，只打印告警：

```text
OHOS: const_finder is not available; skipping icon tree-shaking.
```

代价是图标字体不会被裁剪，包体大约增加 1–2 MB。

> 如果你仍然看到 tree-shaking 失败，先确认用的是 1.2.0 之后的版本。

## 八、常见构建/安装错误

| 现象 | 原因 | 解决 |
| --- | --- | --- |
| 构建卡在浏览器 | 首次 AGC 登录 | 完成浏览器授权 |
| `hvigorw: not found` | PATH 缺 hvigor/bin | 补 PATH |
| `ohpm: not found` | PATH 缺 ohpm/bin | 补 PATH |
| `bm install` 拒绝 | 终端 uid 不是 2000 | 走 hdc shell |
| `aa start` 找不到 Ability | bundle / ability 名不对 | 查 module.json5 |
| 启动后窗口消失 | 锁屏销毁窗口 | `power-shell wakeup` |
| tree-shaking 失败 | const_finder 不兼容 | 升级或 `--no-tree-shake-icons` |
| 安装成功但仍是旧包 | 覆盖安装 / bundle 不一致 | `-r` 并确认 bundle |

构建前建议清理：

```bash
flutter clean
rm -rf ohos/oh_modules ohos/oh-package-lock.json5
flutter pub get
```

> 清理 ohpm 缓存后第一次构建会重新解析依赖，时间会稍长，这是正常的。

## 九、日常开发建议

1. debug 用 `flutter run -d ohos-local`，需要热重载就保持会话；
2. 每次改完插件或 har，先清 `ohos/oh_modules`；
3. 截图用 `flutter screenshot`，日志用 PID 过滤；
4. release 构建前先跑一次 profile，确认 AOT 链路没问题；
5. 签名文件不要进 git，团队用 CI 注入。

## 十、小结

这一篇把 HAP 的主链路走通了：

- `flutter build hap` 背后是 hvigor + ohpm + OHOS SDK + 签名；
- 首次签名需要 AGC 浏览器授权；
- 安装必须走 hdc shell（uid 2000），普通终端会被拒绝；
- 热重载、截图、hilog 都有对应的坑与正确姿势；
- tree-shaking 在缺少 `const_finder` 时会自动跳过。

下一篇进入 AOT：为什么 debug 能跑、release 白屏，以及快照头到底应该长什么样。

## 本篇踩坑记录

### 1. 构建卡在 AGC 登录

- **现象**：终端无输出，像是卡死。
- **原因**：首次签名需要浏览器登录 AGC。
- **解决**：完成浏览器授权；无 GUI 环境用 CI 注入签名。

### 2. bm install 权限不足

- **现象**：`bm install` 报权限错误。
- **原因**：普通终端进程带 HAP token，bundle manager 只接受 uid 2000。
- **解决**：`hdc tconn` 后 `hdc shell "bm install ..."`。

### 3. aa start 启动错包

- **现象**：安装成功，但启动的是旧版本。
- **原因**：bundle name 或 ability name 不一致。
- **解决**：查 `AppScope/app.json5` 与 `module.json5`，用 `-r` 覆盖安装。

### 4. const_finder 导致 tree-shaking 失败

- **现象**：`--tree-shake-icons` 报 ConstFinder 错误。
- **原因**：const_finder 与 kernel SDK hash 不兼容。
- **解决**：升级到 1.3.0（自动跳过）或临时 `--no-tree-shake-icons`。

### 5. grep 误命中

- **现象**：`grep "E/flutter"` 出现无关日志。
- **原因**：bundle 名 `release/Flutter` 包含 `e/Flutter`。
- **解决**：按 PID 或 `grep -w` 精确匹配。

### 6. 锁屏销毁窗口

- **现象**：应用启动后立即消失。
- **原因**：锁屏触发 `Ability onWindowStageDestroy`。
- **解决**：`power-shell wakeup` 并延长息屏时间。

### 7. ohpm 缓存不刷新

- **现象**：替换了 har，但应用行为没变。
- **原因**：har 版本号不变时 ohpm 不会重新解包。
- **解决**：删除 `ohos/oh_modules/.ohpm` 与 `oh-package-lock.json5` 后重跑。

## 相关资源

- [开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)
- [Flutter OHOS 仓库](https://atomgit.com/oh-flutter/flutter_flutter)
- [Flutter OHOS Releases](https://atomgit.com/oh-flutter/flutter_flutter/releases)
- [bm 工具文档](https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/bm-tool.md)
- [DevEco Studio 文档](https://developer.huawei.com/consumer/cn/deveco-studio/)
- [OHPM 官方仓库](https://ohpm.openharmony.cn/)
- [Flutter 构建文档](https://docs.flutter.dev/deployment)
- 上一篇：[让本机成为 ohos-local 设备](/2026/11/18/ohos-pc-flutter-02/)
- 下一篇：[profile / release 构建与 AOT 白屏修复](/2026/11/18/ohos-pc-flutter-04/)

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！
