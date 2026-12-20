'use strict';

// 仅供未来服务端请求处理器使用，不导入浏览器入口。
async function completeLessonModel(runtimeServices, { messages, maxTokens, timeoutMs, signal }) {
  if (!runtimeServices || typeof runtimeServices.chatCompletion !== 'function') {
    throw new Error('platform_model_unavailable');
  }
  const result = await runtimeServices.chatCompletion({ messages, maxTokens, timeoutMs, signal });
  return result.content;
}

module.exports = { completeLessonModel };
