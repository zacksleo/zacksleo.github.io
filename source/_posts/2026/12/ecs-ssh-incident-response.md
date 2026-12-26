---
title: "从 SSH 登录失败查到 root 入侵：一次云服务器应急复盘"
date: 2026-12-26 11:50:00
permalink: 2026/12/26/ecs-ssh-incident-response/
tags:
  - Linux
  - SSH
  - 应急响应
categories:
  - 运维实战
---

> 22 端口可以连通，root 密码却一直被拒绝。通过云控制台核对认证策略后，我们又发现一把陌生公钥正在反复登录 root。

## 前言

这次排查从一个普通的运维故障开始，最后涉及 **SSH 访问恢复、主机入侵处置和疑似数据泄露**。最关键的转折，是把客户端的报错和服务器日志放在同一条时间线上。

本文按真实处置顺序复盘。服务器标识、账号标签、真实网络地址和敏感材料均已脱敏。命令里的地址使用文档示例网段，日志示例经过归纳。

![云服务器事件处置流程](https://raw.gitcode.com/zacksleo/images/raw/main/incident-response/ecs-ssh-incident.png)

图中左侧是管理访问的验证路径，右侧是有了入侵证据后的处置路径。两条路径各有验收条件。

## 一、先确认 SSH 卡在哪一层

### 1.1 按连接阶段拆解报错

同一句「SSH 登录不了」至少可能发生在 TCP、协议握手、主机身份校验、账号认证和会话建立五个阶段。排查顺序应跟着连接过程走。

| 客户端信号 | 已经走到哪一步 | 下一项检查 |
| --- | --- | --- |
| Connection timed out | TCP 连接尚未建立 | 云安全组、路由和本机出口 |
| Connection refused | 目标返回了拒绝信号 | 监听地址、服务状态和防火墙规则 |
| Host key verification failed | 已拿到服务端主机密钥 | 通过独立管理通道核对指纹 |
| Permission denied | 已经进入账号认证 | 生效策略、账号状态和认证日志 |
| 认证通过后立即退出 | 已进入会话建立阶段 | 登录 shell、PAM 和会话脚本 |

本次先用 macOS 上的 `nc` 确认 22 端口，再用 SSH 的详细输出定位握手和认证阶段。

```bash
nc -vz -G 5 192.0.2.10 22
ssh -v -o ConnectTimeout=8 root@192.0.2.10
```

本机成功建立 TCP 连接，并收到了 OpenSSH 服务的握手信息。随后用严格主机校验探测，本机缺少该实例的已知主机记录。

> 端口可达只证明这条 TCP 路径可用。能否登录还取决于浏览器外的主机身份校验、服务端策略和凭据。

### 1.2 检查客户端实际使用的参数

SSH 客户端可能被用户配置文件里的别名、代理或端口覆盖。先打印最终参数可以缩短定位时间。

```bash
ssh -G root@192.0.2.10 |
  awk '$1 ~ /^(hostname|user|port|proxyjump|proxycommand|stricthostkeychecking)$/'
```

这次确认客户端直连目标地址的 22 端口，用户名为 root。排查继续转向云控制台和服务器。

## 二、通过云控制台独立核对主机身份

### 2.1 使用实例 VNC 保留管理入口

云控制台的 VNC 会话已经连接到实例。它提供了独立于公网 SSH 的管理入口，使我们可以查看主机公钥、读取服务配置，并在配置变更后保留回退通道。

在 VNC 终端读取主机公钥指纹。

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

我们把控制台读到的指纹与 SSH 握手中的指纹逐字比对，确认是同一台实例，再提交密码做验证。

### 2.2 区分主机公钥和账号授权公钥

| 公钥的位置 | 用途 | 本次动作 |
| --- | --- | --- |
| 服务端 `/etc/ssh/ssh_host_ed25519_key.pub` | 客户端验证服务器身份 | 校验指纹 |
| 客户端 `known_hosts` | 记住已经验证的服务器身份 | 接受已核对的指纹 |
| 服务端 `/root/.ssh/authorized_keys` | 控制哪些客户端公钥能登录 root | 保全原件后撤销授权 |

需要撤销账号公钥时，服务端的主机身份密钥属于另一套机制。这次登录恢复与账号清理期间继续使用了原主机指纹，便于验证操作对象。

## 三、找出 root 密码登录失败的真正原因

### 3.1 用有效配置解释文件里的矛盾

主配置没有启用对应的 `Include`。一个片段文件里虽然写了 `PermitRootLogin yes`，实际运行配置仍显示 `without-password`。全局 `PasswordAuthentication yes` 也无法解除这条 root 限制。

```text
permitrootlogin without-password
passwordauthentication yes
pubkeyauthentication yes
```

`without-password` 是 `prohibit-password` 的旧别名。OpenSSH 在这种模式下禁止 root 的密码和键盘交互认证。

### 3.2 带着来源地址验证 Match 规则

```bash
sudo sshd -T -C user=root,host=admin.example,addr=198.51.100.20 |
  awk '$1 ~ /^(permitrootlogin|passwordauthentication|pubkeyauthentication|authenticationmethods)$/'
```

我们先检查默认策略，再代入实际来源检查条件规则。查配置时按下面四项核对。

1. 用 `systemctl status sshd` 确认服务与启动参数。
2. 检查主配置是否实际加载片段文件。
3. 用 `sshd -T -C` 展开特定用户和来源的有效配置。
4. 从对应出口发起新连接，并在服务端日志核对结果。

## 四、用登录失败的时间窗口查找异常

### 4.1 将两次登录测试与日志对齐

本机默认公钥试验失败，密码试验也失败。关联服务端日志时，我们重点看时间、认证方式、来源和账号。

```bash
sudo journalctl -u sshd --since '15 minutes ago' --no-pager
sudo tail -n 100 /var/log/secure
```

日志位置因发行版而异。有些系统使用 `/var/log/auth.log`，还有些环境主要依靠 journal 或集中日志。生产环境应按实际采集方式查询。

### 4.2 把 IP 和密钥指纹一起看

VNC 终端检查授权文件后发现三条 root 公钥。其中一把出现在两个来源的成功登录记录里。按保留的日志统计，它在两处分别出现 **12,756 次和 55 次成功认证**，合计 **12,811 次**。清理前还观察到其中一个来源存在活动连接。

```bash
sudo ssh-keygen -lf /root/.ssh/authorized_keys
sudo stat /root/.ssh/authorized_keys
sudo ss -tnp state established sport = :22
```

公钥注释由写入者自定义，适合做排查线索。**公钥指纹和服务端认证事件**提供了更可靠的关联依据。现有证据不足以认定另外两把公钥分别由谁创建。

## 五、先保全证据，再撤销授权

### 5.1 保存原始状态和摘要

处置时保存了原始授权文件、SSH 配置、认证日志及轮转文件，还补存了进程、连接、计划任务和应用日志。保留这些材料便于回溯操作先后，也便于确认修复前后的差异。

```bash
umask 077
evidence_dir=$(mktemp -d /root/incident-evidence.XXXXXX)
sudo cp -a /etc/ssh/sshd_config /root/.ssh/authorized_keys "$evidence_dir/"
sudo sh -c 'cp -a /var/log/secure* "$1/"' sh "$evidence_dir"
(cd "$evidence_dir" && sha256sum sshd_config authorized_keys secure* > SHA256SUMS)
```

示例应在已授权的管理会话中执行。主机上的取证副本用于临时保全。若已确认 root 失陷，应从可信的云控制面或独立存储保存证据和快照，并规范记录交接。

> 计算摘要可以帮助发现副本随后发生的变动。在线主机自己提供的文件与日志仍可能早已被篡改。

### 5.2 关闭已见到的登录路径

- 经明确授权，清空三条 root 公钥授权，并在 SSH 策略中禁用 root 公钥认证。
- 检查现存 SSH 会话，处理与异常来源关联的连接。
- 对两个异常来源应用持久防火墙封禁，并核对运行态规则。
- 保留 VNC 通道，在新连接验证成功后退出旧管理会话。

## 六、从 SSH 扩展到主机持久化排查

### 6.1 找到服务、看护程序与计划任务

只删除授权公钥无法覆盖主机上的其他入口。我们沿着 root 计划任务和 systemd 服务的启动目标追查，发现三个可疑服务。一个进程用类似内核线程的名称隐藏身份，还有程序由定时任务定期尝试拉起。

```bash
sudo crontab -l
sudo systemctl list-timers --all
sudo systemctl list-unit-files --type=service
sudo ps -eo uid,pid,ppid,lstart,comm
```

### 6.2 对照真实执行文件和网络连接

| 观察位置 | 可用于关联的线索 |
| --- | --- |
| 服务单元 | 启动目标、自动重启设置、启用状态 |
| 计划任务 | 执行频率、启动触发条件、脚本路径 |
| 运行中进程 | PID、父进程、实际可执行文件 |
| 活动连接 | 远端地址、端口、发起进程 |
| 磁盘副本 | 摘要、文件时间、软件包归属 |

```bash
sudo systemctl show <unit> -p MainPID -p ExecStart -p UnitFileState
sudo readlink /proc/<pid>/exe
sudo ss -tunap
```

其中一类程序的日志出现了向外部控制端回连失败的记录。另有进程尝试连接外部地址。以进程、服务和文件相互印证后，我们停用并屏蔽三个服务，移除三条相关 root 计划任务，将程序和静态核对过的同源副本移出运行路径保存。

## 七、追踪 Web 入口及业务数据影响

### 7.1 上传记录和命令执行记录能对上

应用日志记录了文件上传，紧接着出现命令执行接口调用和输出文件读取。检查上传目录时，发现 **48 个以 JPG 为后缀的 shell 脚本**。另一个被初筛命中的文件经核对是真实 JPEG，予以保留。

当时 Web 进程以 root 运行。文件上传与命令执行链路一旦串起来，影响范围就可以跨出 Web 目录。生产处置单独禁用了相关接口，并验证其返回 HTTP 403，两个 Web 首页仍返回 HTTP 200。

#### 7.1.1 为什么不能按后缀批量删除

文件名只是一项信号。此处用文件类型和开头的脚本标识复核，再继续关联访问日志和输出文件。这样既隔离已识别的脚本，也避免误删普通业务图片。

### 7.2 HTTP 200 如何变成一条数据事件证据

两份导出文件曾位于公开目录。应用日志记录了对这两个文件的请求，返回 HTTP 200，记录的响应长度与磁盘文件一致。

| 对象 | 观察结果 |
| --- | --- |
| 用户导出 | 690 条用户记录，含标为机器人的记录 |
| 组织导出 | 3 条组织记录 |
| HTTP 日志 | 对应两次成功响应，长度与文件相符 |
| 接收方 | 现有日志未能确认身份或完整接收情况 |

我们将文件移出公开目录，保留隔离副本。记录数与受影响自然人数有区别。管理员账号是否被实际改写，也需要和可信基线比对。

## 八、恢复 SSH 时把变更和验证放在一起

### 8.1 先从管理出口恢复密码访问

先限定当前管理出口，验证能够实际登录并进入交互式终端。用户从另一个出口操作仍然失败，日志与该来源未匹配许可规则相符。之后按明确授权取消来源白名单，保留此前对两个入侵来源的防火墙封禁和 root 公钥禁用。

对候选配置做语法检查，再确认现场服务支持的加载方式。这里的发行版使用 `sshd` 服务单元。

```bash
sudo sshd -t
sudo systemctl reload sshd
sudo systemctl is-active sshd
```

### 8.2 用独立连接避免误判

```bash
ssh -S none   -o PreferredAuthentications=password   -o NumberOfPasswordPrompts=1   root@192.0.2.10 'id -un; hostname'
```

`-S none` 避免复用客户端已认证的连接。配置重载后，我们从本机建立新连接，并在服务端找到对应的 `Accepted password`。另一来源的策略通过 `sshd -T -C` 核验，实际连接测试在本机完成。

## 九、逐项验收在线处置

### 9.1 把成功条件写成可检查的状态

| 项目 | 验收信号 |
| --- | --- |
| SSH 恢复 | 新建连接能进入 root 会话，日志记录密码认证成功 |
| 密钥撤销 | 授权文件为空，单独使用公钥认证被拒绝 |
| 恶意服务 | 三个服务不再运行且已屏蔽 |
| 计划任务 | 相关 root 任务已移除 |
| Web 处置 | 命令执行接口返回 403，首页返回 200 |
| 证据保全 | 保存原始文件、日志、隔离材料与摘要 |

验收包含正向和负向测试。能登录说明管理访问恢复。异常认证被拒、已识别的程序未恢复运行，说明对应的处置措施生效。

### 9.2 记录现场修补的范围

Web 入口的改动发生在服务器上，后续生产部署有可能覆盖它。应用代码也应从正式发布源移除相关能力。首页返回成功仅验证了最小可用性，完整业务回归需要按系统范围单独执行。

## 十、把在线止血与可信恢复分开

### 10.1 重建需要哪些输入

主机已经出现未经授权的 root 登录与多处持久化文件，在线排查无法为整台系统出具可信结论。重建时需要准备以下材料。

1. 云侧快照、访问审计与事件处置记录。
2. 独立可信的系统镜像、应用发布包、配置基线与备份。
3. 对导出数据、后台管理员变动及应用令牌的专项审计。
4. 从可信环境轮换凭据、撤销旧会话，并重新验证业务。

### 10.2 把凭据轮换和部署验证列入恢复计划

- SSH 密码、数据库账号、后台管理员凭据和应用令牌应分开盘点。
- Web 与数据库服务采用独立的低权限账号运行。
- 上传目录限制执行权限，对外路径与管理接口分别审查。
- 将 SSH、Web 和云控制面日志保存在独立的日志系统，设置合理的保留期。

## 总结

这次排查的起点是 SSH 密码认证，转折点是服务端记录了一把陌生公钥的大量成功登录。把认证日志、进程状态、Web 请求和磁盘证据放到同一条时间线上，才能确定哪些入口已经关闭，以及哪些数据和系统状态仍需核验。

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！

## 相关资源

- [OpenSSH 服务端配置手册](https://man.openbsd.org/sshd_config)
- [OpenSSH sshd 命令手册](https://man.openbsd.org/sshd)
- [OpenSSH 客户端命令手册](https://man.openbsd.org/ssh)
- [OpenSSH 密钥工具手册](https://man.openbsd.org/ssh-keygen)
- [阿里云通过快照复制和恢复数据](https://help.aliyun.com/zh/ecs/user-guide/create-a-disk-from-a-snapshot)
- [阿里云云安全中心病毒处置建议](https://help.aliyun.com/zh/security-center/user-guide/use-the-virus-detection-and-removal-feature)
- [NIST SP 800-61 Rev. 3 事件响应建议](https://csrc.nist.gov/pubs/sp/800/61/r3/final)
- [CISA 事件响应操作手册](https://www.cisa.gov/news-events/news/federal-government-cybersecurity-incident-and-vulnerability-response-playbooks)
- [GitHub Pages 上的作者博客](https://zacksleo.github.io/)
