<!-- RDFZ lesson integration -->
# 模拟食堂接入说明

## 运行与教师入口

本仓库已提交完整静态课件，直接发布 index.html 及其引用的 CSS、JavaScript 和数据文件，无需构建、Node 服务或官方运行时。package.json 的 build:data 只用于生成已提交的数据包，不是部署构建步骤。部署配方与能力契约仅由平台 Opus 目录保存，不写入仓库。

当前没有平台教师后台或服务端成绩记录。游戏中的提交、评级与结局都是本机玩法。普通入口 /lesson/<id> 不注入 context.teacher；未来若增加教师查看结果，必须从 /lesson/<id>/results 进入，并在每次服务端请求独立校验 context.teacher，不能以作者身份、前端参数或白名单授权。

## 学生登录与数据边界

班级模式由宿主提供学生登录能力。课件没有身份绑定的提交业务，不在页面启动、关闭登录框或身份消息到达时触发登录。游戏角色 07 号不是平台学生身份。

进度仍保存在 localStorage 的 sim_canteen_save_v1 中，仅属于当前浏览器。匿名与平台已登录服务端记录分开，当前课件不创建后者，也不认领、上传或同步本机存档。共用设备会共用该存档，可以在游戏设置中清空。身份切换不改变本机玩法数据。

未来新增身份提交业务时，应提供明确的“学生登录”按钮，仅由用户点击或未登录提交触发，在当前 frameElement 派发 rdfz:lesson-identity 事件。身份消息必须同时检查 event.source === window.parent 和 event.origin === location.origin，按身份字段去重；身份变化时取消旧请求并重新确认会话，不刷新页面。服务端授权始终以当次请求 context.student 或 context.teacher 为准，并保留访客类型。

## 挂载路径

index.html 在加载资源前按当前 pathname 设置资源基址，兼容无尾斜杠的学生挂载根、教师班级挂载根及共享挂载根，同时保留直接打开本地文件的能力。资源引用使用相对路径，不硬编码课件 ID。

## 平台模型与并发锁

当前检测端与机器对手使用浏览器内确定性算法，没有供应商模型、API Key 或网络模型调用。

未来服务端模型封装位于 server/model.cjs，不包含在静态发布文件中。请求处理层可使用 require('./model.cjs') 取得 completeLessonModel，并调用 await completeLessonModel(runtimeServices, { messages, maxTokens, timeoutMs, signal: request.signal })，返回模型结果 content。runtimeServices 必须来自当前请求，不可缓存供后台任务复用。省略供应商、模型名与 temperature；图像消息使用 { type: 'image', image: { data, mimeType } }。未获得平台能力时跳过相关功能并给出提示。

未来引入服务端存储时，使用当次 context.dataScope.dataRoot 隔离业务目录。withStoreWriteLock 仅包裹短暂本地文件读写：先读取快照，在锁外完成模型、lookupStudent 或其他网络调用，再短暂加锁读取最新记录并合并结果。异步任务创建时固定作用域和所有者，读取结果时重新鉴权。健康检查及顶层启动不得写盘或初始化业务数据。
