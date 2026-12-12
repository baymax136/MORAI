export function defaultConversationId(conversations, ...preferredIds) {
  return preferredIds.find(id => id && conversations.some(row => row.id === id)) ?? conversations[0]?.id;
}
