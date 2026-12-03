---
title: 在鸿蒙PC上进行Flutter开发：环境搭建与工具链准备
date: 2026-11-18 08:07:00
tags: [HarmonyOS, Flutter, 在鸿蒙PC上进行Flutter开发]
categories: [鸿蒙, Flutter, 在鸿蒙PC上进行Flutter开发]
author: 少湖
cover: https://blog.shaohushuo.com/images/flutter-ohos.jpg
permalink: /2026/11/18/ohos-pc-flutter-01/
---

## 前言

欢迎加入[开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)。

2026 年的 HarmonyOS PC 已经不再只是“能装鸿蒙应用的电脑”，它本身就是一台可以承载完整
Flutter 开发链路的 **桌面设备**。但和 Windows / macOS 不同，鸿蒙 PC 上没有现成的
glibc 运行环境，官方 Dart SDK 也没有 musl aarch64 版本，很多“在 mac 上一条命令搞定”的
步骤，在这里需要重新理解一遍工具链。

这篇文章是《在鸿蒙PC上进行Flutter开发》系列的第一篇，目标只有一个：**从零把工具链装好，
让 `flutter doctor` 在鸿蒙 PC 上亮起 HarmonyOS toolchain 的绿灯**。后续的设备识别、
HAP 构建、AOT、Impeller、引擎重建与发版，都会建立在这一篇的环境之上。

> 本文所有命令都在 HarmonyOS PC（`const.product.devicetype = 2in1`，OpenHarmony API 26）
> 上实测，Flutter 版本为 `3.50.0+ohos-1.3.0`。

## 一、为什么要在鸿蒙PC上开发Flutter

在鸿蒙 PC 上开发 Flutter，和在 Windows 上开发 Android、在 macOS 上开发 iOS 的体验
并不一样。它有三个很现实的特点：

1. **目标设备和开发设备是同一台机器**。你不需要额外买一台鸿蒙手机，本机就是
   `ohos-local` 设备，`flutter run` 直接跑在当前桌面里。
2. **没有 glibc**。HarmonyOS 内核拒绝对文件映射执行 `mprotect(PROT_EXEC)`，
   未签名的 ELF 与 AOT 快照无法加载，所以宿主要用的一切工具都必须 **musl + 签名**。
3. **工具链是“Flutter + DevEco”双栈**。Flutter 负责 Dart 编译与产物组织，DevEco 的
   hvigor / ohpm / SDK 负责 HAP 打包与签名，两边缺一不可。

理解了这三点，后面的很多“奇怪报错”就都能解释得通。

## 二、版本矩阵与工具链全景

### 2.1 本文验证过的版本

下表是本系列写作时实际使用的版本组合，建议先用同一套版本跑通，再考虑升级：

| 组件 | 版本 / 要求 | 说明 |
| --- | --- | --- |
| Flutter OHOS SDK | `3.50.0+ohos-1.3.0` | 本文基线，默认 Impeller |
| 上游 Flutter | `3.50.0` | `flutter-3.50-candidate.0` |
| Dart | `3.14.0` | OHOS fork，`DEPS_ohos` pin `81774db5` |
| DevEco Studio | `26.0.0` | 提供 hvigor / ohpm / SDK |
| Command Line Tools | `26.0.0` | 无 GUI 时的命令行工具集 |
| OpenHarmony SDK | API 26 | 引擎与应用目标 API |
| JDK | 17 | hvigor 与签名任务要求 |
| Node.js | 24.x | command-line-tools 自带 |
| hvigor | 7.26.x | command-line-tools 自带 |

> 版本不匹配是环境问题的第一大来源。尤其是 JDK 与 API 版本，建议严格对齐。

### 2.2 工具链调用关系

一次 `flutter run` 在鸿蒙 PC 上大致会经过下面这条链路：

```text
flutter (bash wrapper)
  └─ bin/cache/dart-sdk/bin/dart            # musl aarch64 Dart
      └─ flutter_tools_aot.signed           # 签名后的 AOT 快照
          ├─ frontend_server_aot            # 生成 kernel
          ├─ gen_snapshot                   # profile/release AOT
          └─ hvigorw                        # 调 DevEco 工具链
              ├─ node
              ├─ ohpm
              └─ OHOS SDK / hdc / bm
```

这张图很重要：**Flutter 并不是直接调用 hvigor，而是通过签名后的 `flutter_tools` AOT
快照去调**。这也是为什么第一次运行会在 `bin/cache` 里准备一堆宿主工件。

## 三、安装 DevEco Studio 26 与 Command Line Tools 26

### 3.1 DevEco Studio

从华为开发者官网下载 DevEco Studio 26.0.0：

- [DevEco Studio 官方下载页](https://developer.huawei.com/consumer/cn/deveco-studio/)
- [HarmonyOS 开发者文档](https://developer.huawei.com/consumer/cn/doc/)

安装完成后首次启动需要登录华为开发者账号。DevEco Studio 主要用于：

1. 打开 HAP 工程、查看 `build-profile.json5`；
2. 首次生成签名证书（P12 / CSR / profile）；
3. 需要 GUI 调试时查看设备与日志。

如果你只在命令行工作，DevEco Studio 不是必须常开，但 **签名证书的首次生成**通常还是
在它里面完成最省事。

### 3.2 Command Line Tools

Command Line Tools 是命令行版的 DevEco 工具集，包含 `hvigor`、`node`、`ohpm`、`sdk`、
`hdc` 等。解压后建议放在固定目录，例如：

```bash
mkdir -p "$HOME/command-line-tools"
# 将下载的 command-line-tools 压缩包解压到该目录
tar -xzf command-line-tools-26.0.0.tar.gz -C "$HOME/command-line-tools" --strip-components=1
ls "$HOME/command-line-tools"
# ace-server  clangd  codelinter  hvigor  node  ohpm  sdk
```

这个目录结构很关键，后面的环境变量都围绕它展开。

Command Line Tools 里几个最关键的子目录如下：

| 路径 | 作用 |
| --- | --- |
| `hvigor/bin/hvigorw` | HAP 构建入口 |
| `node/bin/node` | hvigor 运行时 |
| `ohpm/bin/ohpm` | 鸿蒙包管理器 |
| `sdk/default/openharmony` | OpenHarmony SDK |
| `sdk/default/openharmony/toolchains/hdc` | 设备调试桥 |
| `sdk/default/openharmony/toolchains/lib/binary-sign-tool` | ELF / AOT 签名工具 |

其中 `binary-sign-tool` 在后文重建宿主工件时会反复用到，它和 `OpenHarmony.p12`、
`SgnedReleaseProfileTemplate.p7b` 一起，是鸿蒙 PC 上“让工具能被执行”的关键。

## 四、配置 JDK 17、Node、hvigor 与 ohpm

### 4.1 NODE_HOME 为什么必须指向 node/bin

这是本系列第一个真实踩坑点。`hvigorw` 启动脚本里有一行判断：

```sh
if [ -n "${NODE_HOME}" ];then
   EXECUTABLE_NODE="${NODE_HOME}/node"
   if [ ! -x "$EXECUTABLE_NODE" ];then
       fail "ERROR: NODE_HOME is set to an invalid directory,check $NODE_HOME"
   fi
fi
```

它找的是 `$NODE_HOME/node`，而不是 `$NODE_HOME/bin/node`。而 command-line-tools 的
Node 实际路径是 `node/bin/node`。所以：

```bash
# 错误：会报 NODE_HOME is set to an invalid directory
export NODE_HOME="$HOME/command-line-tools/node"

# 正确
export NODE_HOME="$HOME/command-line-tools/node/bin"
```

> 记住这条：**NODE_HOME 指向 `node/bin`，不是 `node` 根目录**。这是 hvigor 与常见
> Node 安装约定不一致的地方。

### 4.2 hvigorw 与 ohpm 的 PATH

`hvigorw`、`ohpm`、`node` 都需要在 PATH 里，否则 Flutter 构建 HAP 时会报
`hvigorw: inaccessible or not found` 或 `ohpm: command not found`。

```bash
export PATH="$HOME/command-line-tools/hvigor/bin:$PATH"
export PATH="$HOME/command-line-tools/node/bin:$PATH"
export PATH="$HOME/command-line-tools/ohpm/bin:$PATH"
```

如果本机还装了 harmonybrew 的 `ninja`、`magick` 等工具，建议把 harmonybrew 放在
depot_tools 之前，避免引擎构建时误用 depot_tools 自带的 ninja。

## 五、环境变量清单

把下面这段写进 `~/.bashrc` 或一个独立的 `bootstrap.sh`，每次开发前 source 一次：

```bash
export CLT="$HOME/command-line-tools"
export DEVECO_SDK_HOME="$CLT/sdk"
export HOS_SDK_HOME="$CLT/sdk"
export NODE_HOME="$CLT/node/bin"
export JAVA_HOME="$HOME/opt/openjdk@17"

export PATH="$CLT/hvigor/bin:$CLT/node/bin:$CLT/ohpm/bin:$JAVA_HOME/bin:$PATH"
```

| 变量 | 作用 | 常见错误 |
| --- | --- | --- |
| `DEVECO_SDK_HOME` | 指向 SDK manager 根目录 | 指到 `sdk/default` 里层，找不到 `default/openharmony` |
| `HOS_SDK_HOME` | Flutter 侧读取的 SDK 根 | 未设置时签名工具找不到 |
| `NODE_HOME` | hvigor 启动 Node | 指到 `node` 根目录 |
| `JAVA_HOME` | hvigor / 签名任务 | 非 JDK 17 |
| `PATH` | hvigorw / ohpm / node | 顺序不对或缺失 |

验证环境：

```bash
java -version
node --version
hvigorw --version
ohpm --version
echo "$DEVECO_SDK_HOME"
```

正常应看到 JDK 17、Node 24.x、hvigor 7.26.x，以及 SDK 目录存在。

## 六、获取 Flutter OHOS SDK

### 6.1 git clone 与 tag

Flutter OHOS 适配仓库在 AtomGit：

- [oh-flutter/flutter_flutter](https://atomgit.com/oh-flutter/flutter_flutter)
- [Release 列表](https://atomgit.com/oh-flutter/flutter_flutter/releases)
- [GitCode 镜像](https://gitcode.com/oh-flutter/flutter_flutter)

推荐直接 checkout 正式 tag，而不是 dev 分支：

```bash
git clone https://atomgit.com/oh-flutter/flutter_flutter.git
cd flutter_flutter
git fetch origin --tags
git checkout 3.50.0+ohos-1.3.0
```

为什么推荐 tag？因为宿主工件的 `flutter_tools_aot.stamp` 记录的是 **commit revision**，
正式 tag 与 Release 上的工件严格对应；dev 分支每次提交都会让 stamp 失配，触发本地重建。

### 6.2 fvm 的 fork 前缀

如果你用 fvm 管理多版本，必须带 fork 别名，否则 fvm 会去官方 `flutter/flutter` 找
`*-ohos-*` tag，一定失败：

```bash
fvm fork list
# 例如别名是 nutpi
fvm use nutpi/3.50.0+ohos-1.3.0
```

> 注意是 `<alias>/<version>`，不是 `<alias>@<version>`。不要为了省前缀把默认源改成
> fork，否则官方版本又装不了。

## 七、验证 flutter doctor

基础验证：

```bash
cd flutter_flutter
export PATH="$PWD/bin:$PATH"
flutter --version
```

期望输出类似：

```text
Flutter 3.50.0+ohos-1.3.0 • channel [user-branch]
Framework • revision 9d9a93c0bb
Engine • revision 371f77202a
Tools • Dart 3.14.0 • DevTools 2.61.0
```

再跑完整检查：

```bash
flutter doctor -v
```

重点关注 HarmonyOS toolchain 段：

```text
[✓] HarmonyOS toolchain - develop for HarmonyOS devices
    • OpenHarmony Sdk at /home/<user>/command-line-tools/sdk
    • Ohpm version ...
    • Node version ...
    • Hvigorw version ...
    • Java version ...
```

![鸿蒙 PC 上的 Flutter Demo 运行窗口](/images/ohos-pc/app-running.png)

上图是环境打通后，在本机 `ohos-local` 设备上运行的 Flutter Demo。能看到窗口正常渲染，
说明 Flutter、Dart、宿主工件与 HAP 安装链路都已经就绪。

## 八、常见环境错误速查

| 现象 | 原因 | 解决 |
| --- | --- | --- |
| `NODE_HOME is set to an invalid directory` | NODE_HOME 指向 `node` 根目录 | 改为 `node/bin` |
| `hvigorw: inaccessible or not found` | `hvigor/bin` 不在 PATH | 追加 PATH |
| `ohpm: command not found` | `ohpm/bin` 不在 PATH | 追加 PATH |
| `Unable to locate a Java Runtime` | 未设置 JAVA_HOME | 安装 JDK 17 并导出 |
| 找不到 `default/openharmony` | DEVECO_SDK_HOME 层级不对 | 指向 `command-line-tools/sdk` |
| fvm 卡死无输出 | 交互提示被吞 / 版本名不匹配 | 先建项目、用正式 tag、带 fork 前缀 |
| `flutter --version` 仓库地址是本地路径 | clone 的 origin 指向本地 | `git remote set-url origin ...` |

## 九、升级与回滚策略

升级 Flutter OHOS SDK 时，建议按下面的顺序：

1. `git fetch origin --tags` 拉取新 tag；
2. `git checkout <新 tag>`；
3. `flutter clean` 清理旧产物；
4. 首次 `flutter --version` 让宿主工件按新 revision 重新准备；
5. 用同一套 Demo 工程跑一次 debug / profile / release。

回滚同样简单：checkout 回旧 tag，再 `flutter clean` 即可。旧 tag 的 Release 工件仍然在，
所以不需要保留本地 `bin/cache`。

> 升级时最容易忽略的是 **AOT stamp**：tag 变了，stamp 就失配，第一次运行会下载或本地
> 重建 `flutter_tools_aot.signed`。这是正常行为，不是环境坏了。

## 十、一键自检脚本

为了避免每次手动敲一长串 export，建议把检查逻辑写成一个脚本：

```bash
#!/usr/bin/env bash
set -e
CLT="${CLT:-$HOME/command-line-tools}"
export DEVECO_SDK_HOME="$CLT/sdk"
export HOS_SDK_HOME="$CLT/sdk"
export NODE_HOME="$CLT/node/bin"
export JAVA_HOME="${JAVA_HOME:-$HOME/opt/openjdk@17}"
export PATH="$CLT/hvigor/bin:$CLT/node/bin:$CLT/ohpm/bin:$JAVA_HOME/bin:$PATH"

need() { command -v "$1" >/dev/null 2>&1 || { echo "missing: $1"; exit 1; }; }
need java
need node
need hvigorw
need ohpm
need hdc
[ -d "$DEVECO_SDK_HOME/default/openharmony" ] || { echo "bad DEVECO_SDK_HOME"; exit 1; }
java -version 2>&1 | head -1
node --version
hvigorw --version | tail -1
ohpm --version
echo "env ok"
```

保存为 `check-ohos-env.sh`，`chmod +x` 后执行。脚本会做四类检查：

1. 命令是否存在；
2. SDK 目录是否存在 `default/openharmony`；
3. JDK / Node / hvigor / ohpm 版本；
4. 环境变量是否导出到当前 shell。

| 检查项 | 期望 | 失败时的下一步 |
| --- | --- | --- |
| `java -version` | 17.x | 安装 openjdk@17 |
| `node --version` | 24.x | 检查 NODE_HOME |
| `hvigorw --version` | 7.26.x | 检查 hvigor/bin |
| `ohpm --version` | 有输出 | 检查 ohpm/bin |
| `default/openharmony` | 存在 | 检查 DEVECO_SDK_HOME |
| `hdc` | 可执行 | 检查 sdk/default/openharmony/toolchains |

> 建议把脚本放在仓库外，避免被 `git status` 干扰；也可以加到 `~/.bashrc` 里自动 source。

## 十一、小结

这一篇把鸿蒙 PC 上的 Flutter 开发底座搭起来了：

- 安装了 DevEco Studio 26 与 Command Line Tools 26；
- 配好了 JDK 17、Node、hvigor、ohpm 与 SDK 环境变量；
- 拿到了 `3.50.0+ohos-1.3.0` 的 Flutter OHOS SDK；
- 用 `flutter doctor -v` 验证了 HarmonyOS toolchain。

下一篇会进入本系列最有意思的部分：**为什么 `hdc list targets` 永远看不到本机，以及
Flutter 是如何把鸿蒙 PC 自己识别成一台 `desktop` 设备的**。

## 本篇踩坑记录

### 1. NODE_HOME 指到了 node 根目录

- **现象**：`hvigorw --version` 报 `ERROR: NODE_HOME is set to an invalid directory`。
- **原因**：hvigorw 脚本判断的是 `$NODE_HOME/node`，而实际 Node 在 `node/bin/node`。
- **解决**：`export NODE_HOME="$HOME/command-line-tools/node/bin"`。

### 2. hvigorw 不在 PATH

- **现象**：`flutter build hap` 到 `assembleHar` 阶段报
  `hvigorw: inaccessible or not found`。
- **原因**：只配了 SDK，没有把 `command-line-tools/hvigor/bin` 加进 PATH。
- **解决**：把 `hvigor/bin`、`node/bin`、`ohpm/bin` 一起加进 PATH。

### 3. JDK 版本不是 17

- **现象**：hvigor 任务或签名阶段报 Java 版本不兼容。
- **原因**：系统默认 JDK 不是 17。
- **解决**：安装 openjdk@17，设置 `JAVA_HOME`，并把 `$JAVA_HOME/bin` 放到 PATH 前面。

### 4. DEVECO_SDK_HOME 层级错误

- **现象**：找不到 `default/openharmony`，签名工具与 sysroot 都缺失。
- **原因**：把 `DEVECO_SDK_HOME` 指到了 `sdk/default`。
- **解决**：指向 `command-line-tools/sdk`，让工具自己拼 `default/openharmony`。

### 5. fvm use 卡死

- **现象**：`fvm use 3.50.0+ohos-1.0.0` 无输出、CPU 100%。
- **原因**：fvm 的交互提示被非交互终端吞掉；版本名与 SDK 自报不一致也会触发。
- **解决**：先建好项目再 pin；版本名用正式 tag；必须带 fork 前缀
  （如 `nutpi/3.50.0+ohos-1.3.0`）。

### 6. 本地 clone 的 origin 泄漏

- **现象**：`flutter --version` 显示的仓库地址是本地路径。
- **原因**：clone 时 origin 指向了本地目录。
- **解决**：`git remote set-url origin https://atomgit.com/oh-flutter/flutter_flutter.git`。

## 相关资源

- [开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)
- [Flutter OHOS 仓库](https://atomgit.com/oh-flutter/flutter_flutter)
- [Flutter OHOS Releases](https://atomgit.com/oh-flutter/flutter_flutter/releases)
- [DevEco Studio 下载](https://developer.huawei.com/consumer/cn/deveco-studio/)
- [HarmonyOS 开发者文档](https://developer.huawei.com/consumer/cn/doc/)
- [bm 工具文档](https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/bm-tool.md)
- [Flutter 官方安装文档](https://docs.flutter.dev/get-started/install)
- [fvm 官方文档](https://fvm.app/)
- [OHPM 官方仓库](https://ohpm.openharmony.cn/)
- 下一篇：[在鸿蒙PC上进行Flutter开发：让本机成为 ohos-local 设备](/2026/11/18/ohos-pc-flutter-02/)

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！
