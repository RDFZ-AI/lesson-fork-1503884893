<!-- RDFZ lesson integration -->

# 模拟食堂接入说明

## 发布与教师入口

使用仓库现有 index.html、assets、sim 和 data/bundle.js 免构建发布。build:data 是重新生成派生数据的工具，依赖外部原始资料，不属于发布步骤。只发布平台配方列出的运行资源，不发布说明、测试、评测截图或 server 目录。部署配方、能力声明和 learningDefinition 仅存放在平台 Opus 目录，不能写入仓库。

本课件是本地推理游戏，不收集平台成绩，不提供教师管理或结果后台。普通页 /lesson/<id> 不注入 context.teacher；今后若增加教师查看结果业务，必须从 /lesson/<id>/results 进入，并由服务端单独验证 context.teacher，不能以作者身份或前端标记代替授权。

入口在加载资源前动态设置 base，保留当前挂载路径，包括教师共享或班级前缀，并补齐目录尾斜杠；不重新导航页面。

## 学生登录与数据边界

shared 模式学生登录由宿主管理。课件启动和关闭宿主登录框后保持可用，不自动弹出登录框。当前游戏没有身份提交业务，不请求平台身份或托管记录接口，也不将本地提交按钮改造成远端提交。

游戏继续使用本机 localStorage 的 sim_canteen_save_v1 保存进度。该存档属于浏览器本地数据，不按平台学生身份分区，同一浏览器的使用者可能共享存档；登录、退出或切换身份均不会将其上传、认领或同步为学生记录。游戏中的“07 号”是剧情角色，不是平台身份。页面常驻显示本机存档说明。需要清除进度时使用游戏设置中的重置功能。

以后增加身份提交时，必须保留显式“学生登录”按钮，仅在用户点击或未登录提交时由当前 frameElement 派发 rdfz:lesson-identity 事件。匿名草稿与已登录记录分开保存，不自动认领。身份变化消息须同时核验 event.source === window.parent 与 event.origin === location.origin，按身份字段去重，取消旧请求并重新确认会话，不通过刷新页面同步身份。

## 平台模型与并发锁

当前检测端、营养评分及机器对手均由本地算法实现，没有大模型调用、供应商直连或 API Key 配置。

server/model.cjs 提供未来服务端封装 completeLessonModel(runtimeServices, { messages, maxTokens, timeoutMs, signal })，返回平台非流式结果的 content。它不属于静态发布资源，也不在浏览器中导入。未来启用服务后，仅在当前请求处理函数中传入该请求的 runtimeServices 调用；不得跨请求缓存授权，不传供应商模型名或 temperature。图像消息使用 {type:'image',image:{data,mimeType}}。当前静态部署没有服务端模型能力，不在界面提供模型功能。

未来服务端每次请求须以 context.student 映射用户并保留 guest 类型，以 context.teacher 单独验证教师权限，以 context.dataScope.dataRoot 隔离业务数据。健康检查不得依赖身份或初始化磁盘。异步任务创建时固定作用域和所有者，读取结果再次鉴权。

withStoreWriteLock 只包裹短暂本地读写。先读取所需快照，在锁外完成模型、lookupStudent 或其他网络调用，再短时间加锁读取最新记录并合并写回；禁止在写锁内等待耗时请求。
