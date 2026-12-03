---
title: 在鸿蒙PC上进行Flutter开发：版本发布、工件上传与 PR 流程
date: 2026-11-18 09:49:00
tags: [HarmonyOS, Flutter, 在鸿蒙PC上进行Flutter开发]
categories: [鸿蒙, Flutter, 在鸿蒙PC上进行Flutter开发]
author: 少湖
cover: https://blog.shaohushuo.com/images/flutter-ohos.jpg
permalink: /2026/11/18/ohos-pc-flutter-07/
---

## 前言

欢迎加入[开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)。

代码写完、真机验证通过，最后一步是 **发版**：打 tag、写 Release Notes、上传工件、创建 PR。

这一步看起来只是“点几下”，但在 AtomGit 上发布带 `+` 的 Flutter 版本号时，有几个非常
反直觉的坑：

- tag 里的 `+` 对 git 完全合法，但 `gc release upload` 不编码；
- 用字面量 `+` 上传会提示成功，附件却不挂载；
- 下载 URL 反而可以直接用字面量 `+`；
- `gc release delete` 不支持，传错只能网页清理。

这一篇以 `3.50.0+ohos-1.3.0` 为例，把发版流程完整走一遍。

## 一、版本号与 tag 规范

Flutter OHOS 的版本号采用 semver build metadata 形式：

```text
<上游版本>+ohos-<批次>
```

例如：

```text
3.50.0+ohos-1.3.0
```

注意不是 `3.50.0-ohos-1.3.0`。`+` 后面的 `ohos-1.3.0` 是 build metadata，语义上不影响
版本优先级，但作为 tag 与 Release 的唯一标识。

创建 tag：

```bash
git checkout <release-commit>
git tag -a "3.50.0+ohos-1.3.0" -m "Flutter 3.50.0+ohos-1.3.0"
git push origin "3.50.0+ohos-1.3.0"
```

> `+` 对 git 是合法字符，`git ls-remote` 与 `git clone --branch` 都能正常处理。

## 二、发版提交包含什么

### 2.1 release notes

新增中英文两份发版说明：

```text
release-notes/Flutter 3.50.0+ohos 1.3.0 ReleaseNote.md
release-notes/Flutter 3.50.0+ohos 1.3.0 ReleaseNote.en.md
```

内容至少包含：

1. 版本概述；
2. 版本配套表；
3. 主要变更；
4. 发布附件清单；
5. 升级说明；
6. 已知限制；
7. 验证记录。

### 2.2 URL 清单

版本切换时，下面这些文件里的地址要一起改：

| 文件 | 内容 |
| --- | --- |
| `bin/internal/dart-sdk-url.ohos` | dart-sdk 与引擎 har 地址 |
| `bin/internal/host-tools-url.ohos` | 宿主工件地址 |
| `README.md` / `README.en.md` | 发版说明链接 |
| `release-notes/README.md` | 版本索引 |
| `docs/ohos-pc-development.md` | 打包示例 tag |

漏改任何一个，用户升级后就会拉到旧工件或 404。

## 三、AOT stamp 与 tag commit

### 3.1 为什么 stamp 要匹配

`bin/cache/flutter_tools_aot.stamp` 的内容是：

```text
<git rev-parse HEAD>:<FLUTTER_TOOL_ARGS>
```

引导脚本会把它与当前 checkout 的 revision 比较。如果 tag commit 与 stamp 不一致，新机器
第一次运行会认为快照过期，转而下载或本地重建。

所以发版顺序必须是：

1. 先完成发版提交；
2. 用该提交重建 `flutter_tools_aot.signed`；
3. 再打包宿主工件；
4. 最后打 tag / 上传。

```bash
git rev-parse HEAD
# 9d9a93c0bb175b1598fb3ea7d1a6e5e186efa9ad
cat bin/cache/flutter_tools_aot.stamp
# 9d9a93c0bb175b1598fb3ea7d1a6e5e186efa9ad:
```

### 3.2 文档提交不要移动 tag

如果发版后还需要修正文档，正确做法是 **新增一个提交**，不要 amend 发版提交或移动 tag。
否则 AOT stamp 会失配，已经上传的工件也要重传。

## 四、打包 17 个附件

以 1.3.0 为例，17 个工件分三类：

| 类别 | 数量 | 来源 |
| --- | --- | --- |
| 三档 HAR | 3 | 本机引擎重建 |
| 其余引擎工件 | 8 | 从上一个 Release 重挂载 |
| 宿主工件 | 6 | 鸿蒙 PC 本机打包 |

### 4.1 三档 HAR

```bash
cp out/ohos_debug_arm64/zip_archives/ohos-arm64/artifacts.zip \
   /tmp/release-1.3.0/ohos-arm64-artifacts.zip
cp out/ohos_profile_arm64/zip_archives/ohos-arm64-profile/artifacts.zip \
   /tmp/release-1.3.0/ohos-arm64-profile-artifacts.zip
cp out/ohos_release_arm64/zip_archives/ohos-arm64-release/artifacts.zip \
   /tmp/release-1.3.0/ohos-arm64-release-artifacts.zip
```

### 4.2 重挂载工件

8 个不需要重建的引擎工件，从上一个 Release 下载后原样重传：

```bash
for f in ohos-arm64-profile-darwin-x64.zip ohos-arm64-release-darwin-x64.zip \
         flutter_patched_sdk.zip flutter_patched_sdk_product.zip \
         dart-sdk-darwin-arm64-ohos.zip dart-sdk-windows-x64-ohos.zip \
         dart-sdk-ohos.zip dart-sdk-ohos-windows-x64.zip; do
  cp "/tmp/previous-release/$f" "/tmp/release-1.3.0/$f"
done
```

### 4.3 宿主工件

```bash
bin/internal/package_ohos_host_tools.sh --tag "3.50.0+ohos-1.3.0"
cp dist/3.50.0+ohos-1.3.0/* /tmp/release-1.3.0/
```

## 五、SHA256SUMS

所有文件放齐后生成校验和：

```bash
cd /tmp/release-1.3.0
sha256sum * > SHA256SUMS
```

`SHA256SUMS` 要一起上传，并在 Release Notes 里说明它覆盖哪些文件。

| 文件 | 用途 |
| --- | --- |
| `SHA256SUMS` | 全量校验 |
| `*artifacts.zip` | 引擎 har |
| `dart-sdk-*.zip` | Dart SDK |
| `*.signed` | 签名宿主工具 |

## 六、gc release create / upload

### 6.1 GC_TIMEOUT

`gc release upload` 对大于 30MB 的文件默认会超时：

```text
Client.Timeout exceeded while awaiting headers
```

解决：

```bash
GC_TIMEOUT=900 gc release upload "3.50.0%2Bohos-1.3.0" ./* -R oh-flutter/flutter_flutter
```

### 6.2 字面量 + 与 %2B

这是最坑的一节。实测结论：

| 操作 | 写法 | 结果 |
| --- | --- | --- |
| `gc release create` | `3.50.0+ohos-1.3.0` | 成功 |
| `gc release upload` | `3.50.0+ohos-1.3.0` | 提示成功，但附件不挂载 |
| `gc release upload` | `3.50.0%2Bohos-1.3.0` | 成功并挂载 |
| `gc release upload` | `3.50.0%252Bohos-1.3.0` | 404 |
| 下载 URL | 字面量 `+` 或 `%2B` | 都可以 |

结论：**下载不需要编码，上传需要单编码 `%2B`**。

### 6.3 上传成功但不挂载

如果上传日志全是 `✓ Uploaded`，但 Release 详情里只有 4 个自动源码包，说明 tag 没有解析到
目标 Release。检查：

```bash
gc release view "3.50.0+ohos-1.3.0" -R oh-flutter/flutter_flutter --json \
  | python3 -c 'import sys,json;d=json.load(sys.stdin);print(len(d["assets"]))'
```

正常应看到 22（4 个源码包 + 18 个上传文件）。

### 6.4 重复 Release

历史上有过 `3.50.0+ohos-1.1.0` 与 `3.50.0%2Bohos-1.1.0` 两个 Release。发版前先确认：

```bash
gc release list -R oh-flutter/flutter_flutter --limit 10
```

工件挂在哪个 tag 下，以 assets 数量为准，不要只看名字。

> `gc release delete` 不支持（405），重复 Release 只能网页清理。

## 七、下载校验

### 7.1 HEAD 401

该 CDN 的 `curl -I` 一律返回 401，这不代表文件缺失：

```bash
curl -I "https://atomgit.com/oh-flutter/flutter_flutter/releases/download/3.50.0+ohos-1.3.0/SHA256SUMS"
# HTTP/2 401
```

### 7.2 Range 206 与 sha256

正确方式是 GET + Range：

```bash
curl -sS -L -r 0-1023 \
  "https://atomgit.com/oh-flutter/flutter_flutter/releases/download/3.50.0+ohos-1.3.0/SHA256SUMS" \
  -o /tmp/head.out -w "%{http_code}\n"
# 206
```

全量校验：

```bash
mkdir -p /tmp/verify-1.3.0 && cd /tmp/verify-1.3.0
BASE="https://atomgit.com/oh-flutter/flutter_flutter/releases/download/3.50.0+ohos-1.3.0"
while read -r sum name; do
  curl -fsSL -o "$name" "$BASE/$name"
done < /tmp/release-1.3.0/SHA256SUMS
sha256sum -c /tmp/release-1.3.0/SHA256SUMS
```

全部 `OK` 才算发布完成。

![发布后在鸿蒙 PC 上验证应用正常运行](/images/ohos-pc/app-running.png)

工件上传与校验只是第一步，最终仍要在真机上确认应用能正常运行；上图是本次验证用 Demo
在鸿蒙 PC 上的运行效果。

## 八、创建 PR

分支与 PR：

```bash
git push origin codex/release-3.50.0-ohos-1.3.0

gc pr create -R oh-flutter/flutter_flutter \
  --base oh-3.50-dev \
  --head codex/release-3.50.0-ohos-1.3.0 \
  --title "release(ohos): 发布 3.50.0+ohos-1.3.0" \
  --body-file /tmp/pr-body.md
```

PR 描述建议包含：

1. 发版提交与 tag；
2. 工件来源（重建 / 重挂载 / 本机打包）；
3. 验证记录（版本号、设备、首帧、sha256）；
4. 兼容性与已知限制；
5. 发版注意（上传编码）。

## 九、Release Notes 模板

### 9.1 必要章节

一份能被用户直接使用的 Release Notes，至少要有：

| 章节 | 内容 |
| --- | --- |
| 版本概述 | 本批次解决什么问题 |
| 版本配套 | Flutter / DevEco / API / Dart |
| 主要变更 | 按主题分组 |
| 发布附件 | 数量、来源、是否重建 |
| 升级说明 | 从哪个版本升级、是否需要 clean |
| 已知限制 | 仍然不能做什么 |
| 验证记录 | 命令与结果 |

### 9.2 可直接复用的模板

````markdown
# Flutter <version> Release Notes

## 版本概述

本版本基于 Flutter <upstream> 适配，主要变更如下：

- 变更一
- 变更二

## 版本配套

| 配套 | 版本 |
| --- | --- |
| Flutter SDK | <version> |
| DevEco Studio | <ver> |
| Command Line Tools | <ver> |
| OpenHarmony API | <api> |
| Dart SDK | <dart> |

## 主要变更

### 主题一

- 根因
- 修法
- 验证特征

## 发布附件

| 类别 | 文件 | 来源 |
| --- | --- | --- |
| 引擎 | ... | 重建 / 重挂载 |
| 宿主 | ... | 本机构建 |

## 升级说明

```bash
git fetch origin --tags
git checkout <version>
flutter clean
flutter --version
```

## 已知限制

- ...

## 验证记录

| 验证项 | 结果 |
| --- | --- |
| 版本号 | ... |
| 设备识别 | ... |
| 首帧 | ... |
````

> 模板不是形式主义：发版说明是用户判断“要不要升级、升级后要不要 clean”的唯一依据。

## 十、小结

发版的核心不是“上传文件”，而是 **一致性**：

- tag、AOT stamp、Release 工件必须对应同一个 commit；
- 17 个工件要分清“重建”与“重挂载”；
- gc 上传要用 `%2B`，下载可以用字面量 `+`；
- HEAD 401 不代表文件缺失，必须用 Range 或全量下载校验；
- PR 要把工件来源与验证记录写清楚。

下一篇是全系列的总索引，把所有踩坑按类别汇总，方便排查时快速定位。

## 本篇踩坑记录

### 1. 大文件上传超时

- **现象**：`Client.Timeout exceeded while awaiting headers`。
- **原因**：默认客户端超时太短。
- **解决**：`GC_TIMEOUT=900`。

### 2. 字面量 + 上传不挂载

- **现象**：上传全部 `✓`，Release 里没有附件。
- **原因**：gc 不自动编码 `+`。
- **解决**：tag 参数写 `%2B`。

### 3. %252B 返回 404

- **现象**：双编码上传报 Release Not Found。
- **原因**：平台只解码一次。
- **解决**：用单编码 `%2B`。

### 4. HEAD 401 误判

- **现象**：`curl -I` 返回 401，以为文件不存在。
- **原因**：CDN 的 HEAD 行为。
- **解决**：用 `curl -r 0-1023` 期望 206，或全量下载。

### 5. 重复 Release

- **现象**：同名版本出现 `+` 与 `%2B` 两个 Release。
- **原因**：历史发版编码不一致。
- **解决**：以 assets 数量确认目标；发版前先 `gc release list`。

### 6. 无法删除 Release

- **现象**：`gc release delete` 返回 405。
- **原因**：平台未开放删除。
- **解决**：只能网页清理，发版前务必确认 tag。

### 7. AOT stamp 与 tag 不一致

- **现象**：新机器首次运行会本地重建 AOT。
- **原因**：stamp 记录的是另一个 commit。
- **解决**：用 tag commit 重建并重新打包宿主工件。

## 相关资源

- [开源鸿蒙跨平台社区](https://openharmonycrossplatform.csdn.net)
- [Flutter OHOS 仓库](https://atomgit.com/oh-flutter/flutter_flutter)
- [Flutter OHOS Releases](https://atomgit.com/oh-flutter/flutter_flutter/releases)
- [3.50.0+ohos-1.3.0 Release](https://atomgit.com/oh-flutter/flutter_flutter/releases/tag/3.50.0+ohos-1.3.0)
- [GitCode 镜像](https://gitcode.com/oh-flutter/flutter_flutter)
- [Flutter 发布流程文档](https://docs.flutter.dev/release/archive)
- [Semantic Versioning](https://semver.org/)
- 上一篇：[引擎源码构建与三档 HAR 产物](/2026/11/18/ohos-pc-flutter-06/)
- 下一篇：[全流程踩坑总索引](/2026/11/18/ohos-pc-flutter-08/)

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！
