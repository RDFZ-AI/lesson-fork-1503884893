<!-- RDFZ lesson integration -->
# 平台课件接入说明

## 运行与发布

本项目为零依赖、免构建的静态游戏。入口为 index.html，只发布入口引用的 assets、sim 脚本及 data/bundle.js；文档、测试、评测截图、工具与 server 目录不进入静态发布包。package.json 的 build:data 是数据生成工具，依赖外部原始资料，部署时不执行。部署配方、capabilities 与 learningDefinition 仅保存在平台 Opus 目录，不写入仓库。

入口在加载资源前按当前 pathname 设置资源基址，兼容无尾斜杠的普通挂载根、共享教师挂载根和班级教师挂载根，同时保留直接打开 index.html 的能力。所有运行资源均为本地相对引用。

## 教师入口与结果边界

本课件没有教师后台，也不向平台提交作答结果，采用 Tier 1，resultsKind 为 none。游戏内提交答案只是本机即时判定，不产生平台学习记录。不得将游戏总览或本机存档展示为平台教师管理后台。

普通页 /lesson/<id> 不注入 context.teacher。未来若增加教师结果业务，教师必须从 /lesson/<id>/results 进入，并在每次服务端请求中单独核验 context.teacher；不能按作者身份、前端字段或名单授予教师权限。

## 学生登录与本地数据

shared 模式声明 studentLogin 为 true，登录能力由宿主提供。当前游戏不依赖平台身份，不在加载、取消登录或收到身份通知时触发登录框，不新增身份调试入口。匿名访问及关闭宿主登录框不会阻止游戏运行。

游戏进度仅保存在当前浏览器 localStorage 的 sim_canteen_save_v1 中，不绑定学生身份，不上传、不自动认领为已登录记录。共用浏览器的不同玩家可能看到同一本机存档，可通过游戏设置重置。本机存档不应视为某位已登录学生的成绩或服务端记录。

未来若新增有身份的保存或提交业务，需保留明确的“学生登录”按钮，仅由用户点击或提交时在当前 frameElement 派发 rdfz:lesson-identity 事件；明确提示匿名本地草稿与已登录服务端记录分开保存且不自动认领。身份变化消息必须核验 event.source === window.parent 与 event.origin === location.origin，按身份字段值去重，取消或丢弃旧请求并重新确认会话，不能 reload 页面。授权始终以每次请求的 context.student 和 context.teacher 为准，保留 guest 类型。

## 平台模型与并发锁

当前检测端是本地枚举和概率推断算法，T-06 对抗也由本地规则计算，不调用语言模型，不需要 API Key。

为未来服务端功能提供 server/platform-model.cjs，导出 completeLessonModel(runtimeServices, { messages, maxTokens, timeoutMs, signal })。在官方 SDK 请求处理器内传入该次请求的 runtimeServices，signal 使用 request.signal，返回值为平台非流式结果的 content。不传供应商、模型名或 temperature。图像消息内容使用 { type: 'image', image: { data, mimeType } }。此文件不进入浏览器发布包，当前静态配方不启动 Node 服务或 SDK。

未来接入服务端时，模型调用必须在有效请求上下文中执行；平台能力不可用时跳过相关功能并提示，不直连供应商，不借用已结束请求运行定时任务。按 context.dataScope.dataRoot 隔离业务数据，异步任务创建时固定作用域和所有者，读取时重新鉴权。

withStoreWriteLock 仅包裹短暂本地读写。先读取快照，在锁外调用模型、lookupStudent 或其他网络服务，最后短暂加锁按最新记录合并写回。禁止在锁内等待模型或网络请求。

## 验证

现有核心测试 21 项通过、0 项失败；缺少外部原始数据目录，原始数据哈希核验跳过。已检查入口七项本地资源存在、六个 JavaScript 文件语法有效，以及普通、共享教师、班级教师和 index.html 路径的资源基址解析。尚未执行浏览器交互冒烟，最终候选由平台进行静态资源与页面验证。
