"""Exact slices for masked batches. The encoder and its shape never change."""
import os


def window(model, rows, left, right, features=False):
    """Return all rows but only the queried context positions.

    Leave single sentences on the usual cache and capture path. Keep the
    ordinary implementation available for CPU and for nonstandard models.
    """
    if len(rows) > 1 and os.environ.get('MORAI_POLISH_SLICE') != '0':
        provider = getattr(model, 'provider', None)
        if (getattr(provider, 'device', None) == 'cuda' and
                hasattr(model, '_validated') and 0 <= left < right <= 96):
            from backend16 import Provider
            from replay19 import Reuse
            if type(provider) in (Provider, Reuse):
                ids = model._validated(rows)
                with provider.lock:
                    if (model.model is provider and provider.device == 'cuda'
                            and left < ids.shape[1]):
                        try:
                            return masked(provider.engine, ids, left, right, features)
                        except (ImportError, RuntimeError, OSError, AttributeError, TypeError):
                            # The normal provider owns fallback and error reporting.
                            pass
    result, states = model.hidden(rows)
    return result[:, left:right], [x[:, left:right] for x in states] if features else []


def masked(engine, ids, left, right, features):
    import torch
    with torch.inference_mode(), torch.cuda.device(engine.device):
        tokens = torch.as_tensor(ids, device='cuda', dtype=torch.long)
        values = engine.net(tokens)
        if len(values) != 4 or values[0].shape != (*ids.shape, 7374):
            raise RuntimeError('Invalid mask prediction')
        # Include the discarded outputs in the same finite-value gate.
        limits = torch.stack([t for v in values for t in torch.aminmax(v)])
        ok = torch.isfinite(limits).all()
        selected = values if features else values[:1]
        scores, *states = (x[:, left:right].contiguous().float().cpu().numpy() for x in selected)
        if not ok.item():
            raise RuntimeError('Non-finite masked batch')
        return scores, states
