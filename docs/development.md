# HaulBot Desktop 开发与构建

## 分支与官方同步

本仓 origin 是 Hzllo/HaulBot-desktop；upstream 是 AstrBotDevs/AstrBot-desktop。

| 分支 | 职责 |
| --- | --- |
| main | 只同步 upstream/main，保留官方桌面历史 |
| master | HaulBot 产品基线，集成已验证的定制需求 |
| feat/*、fix/* | 从最新 master 创建，实施、测试和修复需求 |

用户授权 Git 操作后，先检查工作树，再拉取 origin/master 并创建需求分支。官方升级先快进同步 main，再从 master 创建同步需求分支、合并 main、处理冲突；测试与复审通过后才合入 master。main 不承载定制开发。不要强制同步覆盖 master，也不要把官方新版本自动合入产品。

核心与 WebUI 由独立的 Hzllo/AstrBot 维护，其 main 跟踪官方 AstrBot master，master 保存产品定制。跨仓变化逐仓提交和验证；桌面安装包始终使用一份固定核心源码生成内核与 WebUI。

## 工程规范

代码落位与依赖、Rust 实现、原生壳层 JavaScript 和资源脚本分别按
[项目开发规范](../skills/project-development/SKILL.md) 中的条件入口加载。目录和运行流程以
[架构](architecture.md) 与 [源码索引](repository-structure.md) 为准；本页维护分支、验证与构建操作。

## 开发与验证

安装 Node 24.13.0（含 npm）、pnpm 10.28.2、Python 3.12、Rust 1.93.1 及 Tauri 平台依赖。版本以 package.json、Cargo.toml 和 CI 为准。

    pnpm install --frozen-lockfile
    pnpm run prepare:resources
    pnpm run dev

只做资源准备时可使用 prepare:webui 或 prepare:backend；完整发行必须一起生成并验证。修改 Core/WebUI 时在核心仓库开发和验证，不在 vendor 缓存中保存需求代码。

    pnpm run test:prepare-resources
    make lint
    make test

开发编码 → 单元及相关回归测试 → 独立复审 → 修复 → 重新验证 → 安装验收。原生单元测试需要资源占位或实际准备好的资源，发行构建必须使用真实资源。新增脚本应至少覆盖一次真实行为校验，不能仅检查源码字符串。

按改动选择检查：Rust 改动执行 `make lint` 和相关 Rust 测试；资源脚本执行受影响的 Node/Python
行为测试，跨资源或 Bridge 契约变更再执行 `make test` 并核对核心仓消费方。`make test` 在缺少
pnpm 时会跳过 Node 测试，这不代表脚本验证通过。仅 Markdown 改动检查相对链接、引用的真实路径
和 `git diff --check`；新增或修改项目 skill 时再检查 frontmatter 与条件路由。

## 构建与源码选择

默认从 https://github.com/Hzllo/AstrBot.git 的 master 获取源码，缓存到本仓 vendor/AstrBot。构建入口运行 scripts/resolve-build-source.mjs，在资源准备前固定提交并写入 dist/build-source.json；同一安装包的内核与 WebUI 使用该提交。源码 URL、下载目录和产品分支是三个不同概念。

macOS 14+ Apple Silicon 上：

    pnpm run build:macos-arm64

Windows x64 上使用 PowerShell 7：

    pnpm run build:windows-x64

指定历史 tag/提交或需求分支时设置 ASTRBOT_SOURCE_GIT_REF；显式设置 ASTRBOT_SOURCE_DIR 可用独立的本地源码 checkout。仅给本地目录时取其 HEAD；同时给 ref 时，HEAD 必须与 ref 对应提交一致。发行源码必须干净，构建不会强制覆盖本地修改，也不会自动使用相邻的核心目录。

Desktop 与所选 Core 版本必须相同。若核心版本变化，先执行 pnpm run sync:version（使用相同来源参数）、验证并提交四处版本文件，再重新打包；发行脚本不会用未提交版本漂移生成源码包。

macOS 脚本产出 DMG，Windows 脚本产出 NSIS exe。dist 中同时保存 SHA-256、对应 Core/Desktop 源码 zip、构建记录及所选核心提交。构建前后检查源码洁净与提交，Cargo 使用 --locked；Mac 同时执行嵌套签名、应用签名验证及 DMG 完整性验证。生成目录均不入 Git。

### test / prod 安装包

GitHub Actions 的 `Build HaulBot desktop trial` 手动触发参数 `build_env` 可选 `prod`（默认）或 `test`，`core_ref` 仍默认 `master`。测试环境的构建执行者须在仓库 Actions secrets 中配置 `HAULBOT_TEST_TMS_BASE_URL` 和 `HAULBOT_TEST_DATA_BASE_URL`；本地同名变量由受控构建环境注入。以下地址仅为占位示例，不是可用环境：

```bash
# macOS：默认 prod；显式选择也可使用 HAULBOT_BUILD_ENV=prod
pnpm run build:macos-arm64
HAULBOT_BUILD_ENV=test \
HAULBOT_TEST_TMS_BASE_URL='https://tms.example/api' \
HAULBOT_TEST_DATA_BASE_URL='https://data.example' \
pnpm run build:macos-arm64
```

```powershell
# Windows x64 / PowerShell 7
$env:HAULBOT_BUILD_ENV = 'prod'
pnpm run build:windows-x64
$env:HAULBOT_BUILD_ENV = 'test'
$env:HAULBOT_TEST_TMS_BASE_URL = 'https://tms.example/api'
$env:HAULBOT_TEST_DATA_BASE_URL = 'https://data.example'
pnpm run build:windows-x64
```

`test` 必须同时提供两个合法的绝对 HTTP(S) 基地址；禁止凭据、查询参数、fragment、反斜杠及空白，尾部 `/` 会移除。缺值、非法地址或非法 `HAULBOT_BUILD_ENV` 立即失败，只报告变量名和原因，不回退生产。不要对含配置的构建启用 shell trace，也不要打印生成的 Core 文件。`prod` 不读取测试地址，保留所选 Core 的生产默认。

共享 helper 仅在复制后的 `resources/backend/app/` 中替换 `TMS_API_BASE_URL`、`DATA_API_BASE_URL` 和跟随 Data API 的 `TMS_MCP_BASE_URL`，原 Core checkout 不改动。安装后地址固定，运行时环境变量不能切换；源码调试用的 `HAULBOT_TMS_BASE_URL` / `HAULBOT_DATA_BASE_URL` 保持原语义。资源 checkpoint 包含环境及地址输入的摘要，切换环境或修改地址会重建 Core 副本，避免复用另一环境的资源。两个包仍使用同一应用身份和 `~/.haulbot` 数据根。

生产安装包使用 `HaulBot_<version>_macos_arm64.dmg` 和 `HaulBot_<version>_windows_x64_setup.exe`。测试安装包在版本号后插入 `_test`。两端均生成同名 `.sha256` 文件，内容为 SHA-256 和安装包文件名。构建记录使用 `version` 字段记录与 Core、WebUI 和 Desktop 一致的产品版本。

测试源码归档为 `HaulBot-core-source_test.zip`、`HaulBot-desktop-source_test.zip`，构建记录为 `build-record_test.json`（只记环境名，不记录地址）。Core 源码 zip 保留原提交，Desktop 源码 zip 提供构建时注入脚本，重现测试包需由构建环境提供同名配置。测试包的 Actions artifact 为 `HaulBot-<platform>-test-trial`，生产包为 `HaulBot-<platform>-trial`。

### DMG 体积与镜像压实

macOS 先以 `hdiutil create -format UDZO` 创建镜像，再在 `compact-dmg` 阶段使用
`hdiutil convert -format UDZO -tasks 1` 重新封装到临时文件；完整性验证成功后才替换最终 DMG，
随后生成 SHA-256 和构建记录。转换或验证失败立即终止，不生成成功交付记录。`-tasks` 是
`convert` 的参数，不能传给 `create`。此步骤不重新编译应用，也不删除包内资源。

2026-12-04 的真实产物验证：原 DMG 为 1,052,629,905 字节，镜像报告
`CUDIFEncoding-bytes-wasted` 为 585,502,885 字节；单任务重封装约 6.2 秒后变为
467,693,301 字节，减少约 55.6%，该字段归零，分区扇区与 CRC 校验一致，镜像完整性检查通过。
这个字段表示镜像编码中未被引用的空间，区别于镜像内文件系统的空闲容量。排查异常体积时，
使用 `hdiutil imageinfo -plist <镜像路径>` 检查 `Size Information`，不能只比较安装包文件大小。
DMG 与 Windows NSIS 均使用 zlib；平台运行库和封装结构不同，两端体积无需完全相同。

### 随包运行资源

飞书数字员工随包使用固定 Node.js 24.13.0 与官方 Lark CLI 1.0.100，构建时验证各平台官方归档校验和。
归档按固定 SHA-256 缓存在 `runtime/feishu-archives/<sha256>`，可按脚本声明的官方 URL 提前下载并以摘要命名；缓存命中仍校验摘要，缓存损坏即失败。缓存缺失时获取官方归档，验证通过才写入缓存。此目录属于构建缓存，不进入 Git 或发行包。
飞书 worker 只使用 Node 内置模块，不运行 npm 安装，也不修改 Core checkout。
Mac 嵌套签名后刷新二进制摘要，再运行 Rust 资源校验单测与编译；构建记录区分宿主工具链与随包 Node/CLI，并保留来源、许可证、目标架构和最终文件摘要。
Mac 发行入口固定 `CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP=none` 和 `CARGO_PROFILE_RELEASE_STRIP=none`，避免 macOS 27 拒绝装载 Rust strip 后的 proc-macro 动态库（LINKEDIT 字符串表未对齐）。

工作台浏览器需要所选 Core 提交包含 `astrbot/builtin_stars/haulbot_browser/package.json` 和 `package-lock.json`。
两端构建都在复制后的插件目录使用 `npm ci` 安装锁定的 Playwright CLI 和 SDK，关闭安装脚本、开发依赖和命令链接。
构建优先读取 npm 缓存，首次构建或缓存缺失时需要访问 npm 仓库。离线构建前可在独立临时目录复制上述两个文件并执行
`npm ci --ignore-scripts --omit=dev --no-audit --no-fund --no-bin-links` 填充缓存。
构建用随包 Node 校验 CLI 版本和 SDK 加载，不启动浏览器，不下载 Chromium。

长期记忆连接 TMS bootstrap 下发的远程服务，打包不再构建或携带本地记忆运行时（OpenViking、记忆 worker、隔离 site-packages）。Mac 构建机及发行包最低 macOS 14。
知识库使用的本地向量模型 `haulbot_local_embedding` 照常随包：默认 BGE GGUF 权重、macOS/Windows 的 llama-cpp-python 官方 CPU wheel、diskcache wheel 和模型/推理许可证卡片均随源码保存在 `third_party/embedding/`，直接纳入 Git 与 Desktop 源码 zip。打包仅从本地读取并校验固定哈希，把推理库装入随包 CPython、模型与许可证写入 `backend/models`；文件缺失或内容不符立即失败，不联网下载或回退。更新这些资源时按 `scripts/backend/embedding-runtime.mjs` 的固定来源预先获取并验证摘要，一并提交资源和版本/摘要变更。
这组模型与推理资源的准备无需网络；其他 Core、Python、Node 和 Rust 构建依赖仍按现有包管理流程准备。最终用户无需下载权重或安装编译器。
模型与推理库写入 manifest 的 `embedding`；Mac 嵌套签名后只允许 native 文件摘要变化，再编译绑定最终 manifest 的桌面壳。
构建记录保存模型 revision/摘要、推理库版本和许可证；构建输出不入 Git。
离线模型装载是发行门禁，不以模拟构建测试代替真实目标机器验证。

### 增量构建与阶段验收

macOS 发行入口先检查 Python、Node、pnpm、Rust 和 C/C++ 工具，再解析固定源码。每个阶段输出
开始时间、结果与耗时，记录在 `dist/build-timings.jsonl` 和 `dist/build-timings.json`；构建记录
携带已完成阶段，失败阶段仍保留非零退出码。worker 测试与串行 Rust 资源检查并行，全部通过后
才编译桌面壳。

资源复用分层保存于忽略的 `runtime/`：`backend-dependencies/` 缓存解释器与已安装依赖，
`webui-build.json` 记录最后一次 WebUI 输入与产物。
缓存键分别覆盖实际依赖、源码、构建策略、平台、ABI 和工具链；业务 Python 从当前固定 Core
提交重新组包，不从旧 wheel 恢复旧 Python 源码。缓存命中仍检查完整文件集合及内容摘要，损坏
立即失败。缓存使用独立副本，后续签名不会修改缓存原件。

`runtime/build-checkpoints/resources.json` 保存同一源码和工具输入下成功准备的资源摘要；签名
和摘要定稿后重新记录。下游失败时使用同一发行命令重跑，只有输入及完整资源树均相符才复用。
冒烟、签名、签名后摘要、Rust 门禁、最终应用签名和 DMG 校验每次继续执行。资源被改动会失败，
需要重建时删除该 checkpoint；重置某层缓存则删除对应目录或 WebUI 记录，不改应用数据。
冒烟在原 45 秒启动期限内等待版本 API 可响应，再执行原 10 秒预算内的完整版本、首页和入口
资源摘要校验；静态首页提前返回不作为应用 API 已就绪的依据。
依赖约束采用范围时，缓存保留首次成功解析的版本，更新约束或删除该依赖缓存才重新解析。

包内 Python 验收由 `scripts/ci/verify-packaged-core.py` 执行：指定 backend、相同提交的干净
Core 测试源码、完整 SHA、测试依赖目录及本次受影响的测试文件。它使用包内解释器和模块，补齐
子进程 PATH，在临时数据根运行，并验证模块来源、输出 JSON 结果；不安装依赖或读取真实账号。
独立产物复核可与这组只读测试并行，完成后统一卸载本次验证挂载。不要把源码态测试替代包内测试。

官方知识库文档由所选 Core 提交中的 `astrbot/core/knowledge_base/official_documents/` 维护；新增、修改或删除文档应在 Core 仓库提交，再固定该提交构建。目录递归收录全部文件，保留嵌套路径，不维护固定文件数或扩展名白名单。
`scripts/backend/official-knowledge-base.mjs` 从 Core 源目录生成逐文件 SHA-256 清单，并与复制后的 `backend/app/astrbot/core/knowledge_base/official_documents/` 对照，漏复制、内容变化、额外文件或符号链接均失败。
最终 manifest 必须包含 `officialKnowledgeBase`：名称为“官方知识库”，`path` 为包内目录，`files[].path` 相对该文档目录。资源检查、CI 冒烟和 Rust 打包启动校验沿用同一契约；构建记录保存完整清单。无需增加环境变量，Core 源码运行直接读取模块相邻文档目录。

TOML 清单在所有平台统一以 LF 检出，保证 Tauri 序列化的输入格式一致。

### CI 与发行

在 **Actions → Build HaulBot desktop trial → Run workflow** 中选择产品分支 `master`。默认分支 `main` 用于同步上游，执行的是另一份工作流。需求分支推送工作流文件时只检查脚本，不构建安装包。

1. 确认两个仓库的产品版本都是同一 `X.Y.Z`，Core 已提交 `changelogs/haulbot/vX.Y.Z.md`。每次正式发包使用新的版本号。
2. 保持 `publish_release` 关闭即可只构建和上传 Actions artifacts。工作流先固定 `core_ref` 对应的提交，再让两个平台使用同一份 Core 构建。测试包只在 Actions 中交付。
3. 确认允许公开发布后，选择 Desktop `master`、`core_ref=master`、`build_env=prod`，勾选 `publish_release`。只有两个平台都构建成功，发布任务才读取本次运行的两份产物。它核验文件名、环境、版本、两个提交、安装包大小和 SHA-256，并从对应 Core 源码归档读取本版 Markdown。缺包、版本不符、缺少说明或同名标签已存在都会阻止发布。
4. 仅发布任务拥有写权限。`gh release create` 将 `vX.Y.Z` 指向本次构建的 Desktop 提交，上传两个安装包和校验文件、两份对应源码，以及两个按平台区分的构建记录，随后公开 `HaulBot vX.Y.Z`。若上传中断，先检查 GitHub 中的草稿和标签。不要覆盖已发布的版本。

发布后从 [GitHub Releases](https://github.com/Hzllo/HaulBot-desktop/releases) 核对标签、更新说明、两端安装包及摘要，并在旧版客户端手动检查和下载验证。应用只读取已公开的最新正式版，运行时无需 GitHub 凭据。

内部试用 Windows 包未签名，Mac 使用 ad-hoc 签名且不公证；正式对外发行需完成相应签名、公证和目标系统安装验收。更新采用完整安装包覆盖安装。首次升级到账号隔离版会清空旧数据，分发前请核对[数据说明](data-migration.md)，只在隔离的测试账号和数据根验收升级。应用与安装器采用原白底圆角图标；界面和启动标识使用用户提供的 ICO，最大为 64×64，不能视为高清母版。

### 资源安全边界

现有资源校验继续保留：Core 最低能力版本、WebUI assets/version、index/入口摘要、runtime-manifest.json 和可执行文件绑定，以及运行中版本与资源核对。打包态不混用不同资源根。运行流程见 [架构](architecture.md)，变量见 [环境变量](environment-variables.md)。

附带源码 LICENSE、版权说明及第三方声明保持原文；产品界面的推广/外链移除不改变对应源码交付要求。
