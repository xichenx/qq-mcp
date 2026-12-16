# QQ MCP 发布指南

第一阶段使用 GitHub Actions、Release Please 和 npm Trusted Publishing。维护者审核并合并版本 PR 后，GitHub Release 和 npm 使用同一份经过安装测试的压缩包。同一提交还会构建两个架构的 Docker 镜像。普通 PR 只验证，直接推送标签不会触发发布。

## 发布架构

实线是第一阶段的发布路径。虚线表示后续计划或下游使用方式。发布软件不托管 QQ 会话，也不会创建常驻的远程服务。

```mermaid
flowchart TD
    A["qq-mcp GitHub 仓库"] --> B["GitHub Actions"]
    B --> C["类型检查、自动化测试、TypeScript 构建"]
    C --> D["npm pack、隔离安装、CLI 与 MCP 验证"]
    D --> E["Release Please 创建或更新版本 PR"]
    E -->|人工合并后再次验证| G["GitHub Release · 标签、更新日志、tgz、SHA256SUMS"]
    G -->|同一份 tgz · OIDC| F["npm"]
    F -.-> I["MCP Registry"]
    I -.-> R["MCP 工具目录"]
    G -->|同一提交| H["Docker 原生构建与容器验证"]
    H --> J["GHCR · amd64 + arm64"]
    J -->|可选同步| K["Docker Hub"]
    F -.-> L["本地 Agent · stdio"]
    L -.-> N["Codex / Claude Code"]
    L -.-> O["Cursor / WorkBuddy"]
    J -.-> M["用户自托管的远程服务"]
    K -.-> M
    M -.-> P["ChatGPT / Claude"]
    M -.-> Q["手机 Agent"]
    style A fill:#24292f,color:#fff
    style B fill:#2563eb,color:#fff
    style F fill:#cb3837,color:#fff
    style G fill:#176645,color:#fff
```

## 发布流程

```mermaid
flowchart LR
    A["提交代码"] --> B["CI 检查"]
    B --> C{"测试通过？"}
    C -->|否| D["修复问题"]
    D --> A
    C -->|是| E["合并 main"]
    E --> F["Release Please 生成版本 PR"]
    F --> G["审核版本号和 CHANGELOG"]
    G --> H["合并后重新测试和打包"]
    H --> I["GitHub Release"]
    I --> J["npm 发布并核对完整性"]
    I --> K["双架构构建与容器验证"]
    K --> L["GHCR 发布与镜像核验"]
    L -->|按需开启| M["Docker Hub 同步"]
```

- [CI](../.github/workflows/ci.yml) 面向发往 main 的 PR，也可手动运行。Release 工作流复用它检查 main 和补发标签。测试使用 GitHub 托管的 Ubuntu、Node 24、Chrome 和模拟 Android，不需要 QQ 密钥、设备或登录数据。
- [Release](../.github/workflows/release.yml) 仅在原仓库发布。仓库内容写权限只给版本管理和附件上传任务，镜像发布单独使用 packages:write。npm 任务只有读取权限和 OIDC 身份，直接发布 CI 产物，不重新打包。
- [版本策略](../release-please-config.json) 和 [版本清单](../.release-please-manifest.json) 从现有 v0.2.0 开始。使用 `feat: 支持图文发布` 触发功能版本，使用 `fix: 修复回执` 触发修复版本。仅修改文档通常不会产生新版本。首个功能版本预期为 v0.3.0，以版本 PR 为准。
- Release Please 通过 GitHub API 创建 Release。同一次工作流根据其输出继续发布，避免依赖默认令牌创建的发布事件再次触发 Actions。

## 首次启用

1. 确认拥有 npm 的 `@xichenx` 作用域和公开发布权限。GitHub 用户名不会自动授予 npm 权限。若改名，同步更新 package.json、锁文件、验证脚本、工作流和本页示例。公开发布前确定代码许可及第三方资源授权。
2. 在仓库 **Settings → Actions → General** 允许使用所列 Actions，允许 GitHub Actions 创建 PR，并确认组织策略允许工作流声明的写权限。用默认 `GITHUB_TOKEN` 创建的版本 PR 可能不会自动运行 PR 检查。若分支保护要求检查，使用 GitHub App 安装令牌作为 Release Please 的 `token`，或按仓库策略手动触发对应检查。
3. 在 **Settings → Environments** 建立 `npm`，允许 main 和受保护的版本标签 `v*`，按需指定审核人。建议保护 main、版本标签和工作流文件。不要把个人 QQ 凭据、隧道配置、账号目录或 npm 长期令牌放进 Actions。
4. 在 npm 的 **Trusted publishing** 配置 GitHub Actions，填写下表。CI 使用 GitHub 托管 runner，npm CLI 需至少 11.5.1。npm 配置必须与实际发布任务一致。
5. 先手动运行 **CI** 查看产物。合并版本 PR 前核对 package.json、package-lock.json、版本清单、CHANGELOG.md 和预期的 v 标签。只在准备正式对外发布时合并。

| npm 字段 | 值 |
| --- | --- |
| Package | `@xichenx/qq-mcp` |
| Owner | `xichenx` |
| Repository | `qq-mcp` |
| Workflow filename | `release.yml` |
| Environment | `npm` |

### 新包首次发布

如果 npm 账号支持在首发前为待创建的包配置可信发布者，优先提前配置并在有效期内首发。如果只能给已有包配置，先为 `npm` 环境设置人工审批，等 GitHub Release 生成后，从该 Release 下载 tgz 和 SHA256SUMS。用有权限的 npm 账号完成登录和二次验证，在下载目录中检查并发布这份产物。下面以 v0.3.0 为例，只有最后一行会实际发布。

```sh
shasum -a 256 -c SHA256SUMS
npm whoami --registry=https://registry.npmjs.org/
npm publish ./xichenx-qq-mcp-0.3.0.tgz --ignore-scripts --access public --dry-run
npm publish ./xichenx-qq-mcp-0.3.0.tgz --ignore-scripts --access public
```

随后配置 npm Trusted Publishing，批准待执行的 npm 任务。它会核对已有版本的 SHA-512，后续版本使用 OIDC。若 npm 任务已失败，按下文恢复。

## Docker 发布

[Docker 工作流](../.github/workflows/docker.yml) 由 CI 和 Release 复用。PR 和手动运行 **CI** 时只做双架构构建与断网容器测试。正式发布时，GitHub Release 标签和附件校验通过后，Docker 与 npm 并行运行。任一渠道失败时单独检查对应任务。

| 渠道 | 启用方式 | 镜像示例 |
| --- | --- | --- |
| GitHub Container Registry | 默认，仓库允许 Actions 使用 `packages: write` | `ghcr.io/xichenx/qq-mcp:0.3.0` |
| Docker Hub | 可选，预先建立 qq-mcp 仓库。在 GitHub Actions 的 Variables 设置 `DOCKERHUB_USERNAME`，在 Secrets 设置具有该仓库推送权限的 `DOCKERHUB_TOKEN` | `docker.io/<用户名>/qq-mcp:0.3.0` |

- 首发后检查 GHCR 包的可见性和仓库关联。希望用户匿名拉取时，在包设置中确认公开，仓库公开不保证容器包公开。若已有同名包，先为当前仓库授予 Actions 写权限。
- 两个原生 Linux runner 分别构建 amd64、arm64。容器必须能以非 root 用户启动、写入会话目录，且健康检查返回 200、无凭据访问 MCP 返回 401。断网测试还会用 sharp 生成 PNG，并检查 Chromium 是否实际用文泉驿正黑渲染中文。测试不连接 QQ。
- 两个平台都通过后，合并 GHCR 的 `build-<运行编号>-<架构>` 中间标签为完整版本。脚本校验架构、版本和提交。只有 GitHub 当前最新正式版才会更新 `0.3`、`latest` 等浮动标签。生产建议固定版本或 Actions 摘要里的镜像 digest。
- Docker Hub 同步时复制全部平台，校验清单与 GHCR 相同。未配置用户名时跳过，无需 Docker Hub 密钥。已存在的完整版本不覆盖，若版本或提交不符则停止。
- 使用 `docker buildx imagetools inspect ghcr.io/xichenx/qq-mcp:0.3.0` 检查平台清单。版本仅作示例，实际使用请参阅 [NAS 部署](self-host.md)。

## 本地演练

在干净的仓库副本执行，需有 Node、npm、Chrome、Python 3。运行这些命令不会发布 npm 包或发送 QQ 动态。

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
node --test --test-concurrency=2 dist/*.test.js
python3 -B android/test_journal.py
npm run verify:package
bash scripts/test-docker-release.sh
# 本机的 Docker 引擎启动后验证当前架构
docker build -t qq-mcp:smoke .
bash scripts/smoke-docker.sh qq-mcp:smoke
```

[验证脚本](../scripts/verify-package.mjs) 检查版本一致性、包内文件清单、命令行预览、MCP 握手、工具发现和卡片读取。产物位于 `release-artifacts/v<版本>/`。仅包含发布入口、生产构建、卡片、Android 手帐运行文件、README 和包元数据。若生成目录残留旧文件，使用干净副本重新构建。

## 发布结果及失败恢复

| 现象 | 处理 |
| --- | --- |
| main 检查通过但没有 Release | 查看是否有符合规范的提交或待合并版本 PR。普通功能提交不会直接发布 |
| GitHub Release 已建，附件或 npm 失败 | 优先在原 Actions 运行记录选择 **Re-run failed jobs**。已经存在的附件必须逐字节一致 |
| 原 Actions 产物过期 | 手动运行 Release，指定已有正式 Release 的标签，例如 `gh workflow run release.yml --ref v0.3.0`。只支持包含该工作流的版本。选择 main 将失败 |
| Docker 或 Docker Hub 失败 | 检查双架构 runner、GHCR 包写权限及可选 Docker Hub 凭据，重跑失败任务。手动补发使用原 Release 的 v 标签，旧版不会移动最新版镜像标签 |
| npm 返回权限错误 | 核对作用域、可信发布者、工作流文件名、环境、首发配置与 npm 版本 |
| 附件或 npm 同版本校验不一致 | 停止并排查来源，不覆盖已有文件。修复后发布新版本 |

发布后核对 GitHub Release 附件和 npm 版本。使用固定版本执行 `npx -y @xichenx/qq-mcp@0.3.0 posts` 即可启动 stdio 服务，由 MCP 客户端完成握手。真实发布仍需用户自行登录、启用权限并确认。

参考 [Release Please Action](https://github.com/googleapis/release-please-action)、[npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) 和 [GitHub Actions 事件](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)。
