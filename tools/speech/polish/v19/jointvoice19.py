"""One optional temporal spotter. It never gets a draft or reference text."""
from pathlib import Path
import hashlib
from copy import copy
import numpy as np
from voicelist19 import NAME,COUNT
from weights19 import TAPS

EARLY=(5,8,11,14,17)
MODES={'bigrams-v1':TAPS,'bigrams-v2':EARLY}


def read(folder,cfg):
    key=cfg.get('voicing')
    if key is None and NAME not in cfg['sizes'] and NAME not in cfg['files']:
        return
    if key not in MODES or cfg['sizes'].get(NAME)!=COUNT*2:
        raise ValueError('Invalid spotter layout')
    blob=(Path(folder)/NAME).read_bytes()
    if (len(blob)!=COUNT*2 or hashlib.sha256(blob).hexdigest()!=cfg['files'].get(NAME)
            or not np.isfinite(np.frombuffer(blob,dtype='<f2')).all()):
        raise ValueError('Invalid spotter file')
    return MODES[key],blob


class Joint:
    """Use the same acoustic parameters as the CTC reader, including on shifted clips."""
    def __init__(self,setting,tower):
        from voicing19 import network
        levels,blob=setting
        self.net=network(blob,tower.device)
        if tuple(tower.levels)!=TAPS:
            raise ValueError('Mismatched reader levels')
        self.tower=tower
        self.shared=tuple(levels)==tuple(tower.levels)
        if not self.shared:
            self.tower=copy(tower)
            self.tower.levels=tuple(sorted(set(levels)|set(TAPS)))
            self.voice=[self.tower.levels.index(t)for t in levels]
            self.reader=[self.tower.levels.index(t)for t in TAPS]

    def batch(self,waves):
        import torch
        parts=self.tower.batch(waves)
        targets=parts if self.shared else [q[:,self.voice] for q in parts]
        packed=torch.nn.utils.rnn.pad_sequence(targets,batch_first=True)
        if len(parts)==1:
            logits=self.net(packed)
        else:
            sizes=torch.tensor([len(v)for v in parts],device=packed.device)
            mask=torch.arange(packed.shape[1],device=packed.device)[None,:]<sizes[:,None]
            logits=self.net(packed,mask)
        outputs=logits.float().cpu().numpy()
        if not np.isfinite(outputs).all():
            raise ValueError('Invalid acoustic spotter result')
        main=parts if self.shared else [q[:,self.reader]for q in parts]
        return main,[outputs[i,:len(q)]for i,q in enumerate(main)]

