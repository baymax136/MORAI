// This job belongs to the paired computer. Closing a settings sheet or putting
// a phone to sleep must not leave half of a preset applied.
export function createSpeechBundles(asr) {
  let job, issue = '';
  async function run(state, plan, allowed, apply) {
    function check() {
      if (state.cancelled) throw Error('下载已取消。');
      if (!allowed()) throw Error('电脑配置或管理权限已变化，请刷新后重试。');
    }
    try {
      for (const [i, part] of plan.parts.entries()) {
        check();
        state.label = (i + 1) + '/' + plan.parts.length + ' · ' + part.name;
        if (asr.getStatus().installing) throw Error('已有模型在下载。');
        await new Promise((resolve, reject) => asr.startInstall(plan.config.localModel, {
          includePunctuation: false, refine: part.refine ? part.id : false, onComplete: resolve, onError: reject
        }));
      }
      check();
      if (!asr.isReady(plan.config.localModel) || plan.parts.some(p => p.refine && !asr.isRefinerReady(p.id)))
        throw Error('有组件未通过校验，请重试。');
      await asr.ensureRecognizer(plan.config.localModel);
      check();
      apply();
    } catch (error) {
      issue = error.message + ' 组合包未启用。';
    } finally { job = undefined; }
  }
  return {
    get busy() { return !!job; },
    start(plan, allowed, apply) {
      if (job || asr.getStatus().installing) throw Object.assign(Error('已有模型在下载。'), { status: 409 });
      issue = '';
      job = { cancelled: false };
      void run(job, plan, allowed, apply);
    },
    cancel() { if (job) job.cancelled = true; },
    clear() { issue = ''; },
    status(local) {
      if (job) return { ...local, installing: { ...local.installing, bundle: job.label } };
      return issue && !local.installing ? { ...local, error: issue } : local;
    }
  };
}
