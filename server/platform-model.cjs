'use strict';

// 仅供未来服务端请求处理器使用，不作为浏览器资源发布。
async function completeInRequest(runtimeServices, { messages, maxTokens = 1024, timeoutMs = 30000, signal }) {
  if (!runtimeServices || typeof runtimeServices.chatCompletion !== 'function') {
    throw new Error('当前请求未提供平台模型服务');
  }
  const result = await runtimeServices.chatCompletion({ messages, maxTokens, timeoutMs, signal });
  return result.content;
}

module.exports = { completeInRequest };
