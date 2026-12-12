const statuses = new Set(['active', 'paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete']);
const counter = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export function publicThreadGoal(goal, threadId) {
  if (goal === null) return null;
  if (goal?.threadId !== threadId || typeof goal.objective !== 'string' || !statuses.has(goal.status)) return;
  return {
    objective: goal.objective,
    status: goal.status,
    tokensUsed: counter(goal.tokensUsed),
    tokenBudget: counter(goal.tokenBudget),
    timeUsedSeconds: counter(goal.timeUsedSeconds)
  };
}
