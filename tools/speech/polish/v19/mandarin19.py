"""Independent Mandarin supervision for the CTC reader, training speakers only."""
import hashlib,io,random,re,tarfile,sys
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from field19 import samples,h,data,save,TRAIN,DEV,NEW,letters,digest,SEED,fingerprint
from sources19 import download

PREFIX='https://huggingface.co/datasets/AISHELL/AISHELL-1/resolve/bbe295d530192a4cd41644b711c9aecd087df653/'
FILES={
    'data_aishell/transcript/aishell_transcript_v0.8.txt': (10091431,'05217b79e3df3f9ea07f667bf028e7b1a4e39d2a'),
    'data_aishell/wav/S0002.tar.gz': (36455331,'5700ffa081f42c5a1be701147e680490fa494db959ca3c10ae205c3658af159f'),
    'data_aishell/wav/S0003.tar.gz': (42385634,'c15938c88bcdd0f5b2ad4b64862d2bdd0a577fdb966777aceb84572aea105517'),
    'data_aishell/wav/S0004.tar.gz': (25559425,'c9169b501da24ad2b91ffd802a06bf4ed145860b96dd088188be30465d7ef058'),
    'data_aishell/wav/S0005.tar.gz': (27690975,'bb3fccdc61ce80f5f452296dc4290cc57107aa3842895e85e94b4d6423943b0f'),
    'data_aishell/wav/S0006.tar.gz': (33459193,'90f1bf29e19e2ed512122896f67314ff6df551ac2d38ef78719478f4c911c626'),
    'data_aishell/wav/S0007.tar.gz': (43863213,'8334cbe4accfdf00fb7d5da0a0775dad526a47c066ff8bf596c80c4fe65e4dbd'),
    'data_aishell/wav/S0008.tar.gz': (35880264,'dda9ae858968f11d65a6b699448beb3f4a23ef8b4437616e86dbd88108ce5fcf'),
    'data_aishell/wav/S0009.tar.gz': (41045508,'df35e0c9ac3e28c13172ffc23360b33fbf1935c2b871f1449b38434a6f856333'),
    'data_aishell/wav/S0010.tar.gz': (36789063,'965c41ccb7e0b3faab059ab6ddab7f99ad9020c993fcfa85cd9f77d745078e7b'),
    'data_aishell/wav/S0011.tar.gz': (34740794,'887f0ac40f1fcbeee96283fe140bf57ca7b1401f476618cc4229a6d2b25d8fc5'),
    'data_aishell/wav/S0012.tar.gz': (44520905,'af572911303fe3cf1a53550a68e3df7f5a975dbcf77f6378244c930547522004'),
    'data_aishell/wav/S0013.tar.gz': (44549302,'06a3f73739af34e2baf4da13480fe473e77703dd6757775b9d10ae32bf9ee728'),
    'data_aishell/wav/S0014.tar.gz': (54668640,'afe5141addf482ab718036795136d0fa710f8cc9b7881cbf47da4535b2bf37d1'),
    'data_aishell/wav/S0015.tar.gz': (42485842,'96c21aa80b630fa12420d6fd0b4e55b6db33273674b0e0b188439c5a0fdc2a41'),
    'data_aishell/wav/S0016.tar.gz': (48270025,'917d662f6d0c5efe35d3a560a8e72b5fbe934105a615a9f5c97ae688d6a0b4ba'),
    'data_aishell/wav/S0017.tar.gz': (36504805,'2104306e5ca4bb5f9df1f4cc6c8735657f4948ab21de7f6f895b30dc2cf7bd37'),
    'data_aishell/wav/S0018.tar.gz': (34279560,'373b26397a8e9b2819018c369cc27d7e00f405dbd1cc909ec75550c942fc671c'),
    'data_aishell/wav/S0019.tar.gz': (42639774,'d503949c0b78d0637cdb8dac0a08c2680f3148f15baea3423bd88d2ce1656995'),
    'data_aishell/wav/S0020.tar.gz': (37812440,'fdafd0add9e79de872f259387c514d7012ec5ac6b1c5c190eb69a096ac284db2'),
    'data_aishell/wav/S0021.tar.gz': (31980647,'5e93e8f5e6b265a6be47e961b51e06da9cd73b639d86f1d4ab0e480bedd93956'),
    'data_aishell/wav/S0022.tar.gz': (32459386,'5853b5c0a92760547d9caebab4e6679cb7ebc1ab919df35f2076fcff319302e2'),
    'data_aishell/wav/S0023.tar.gz': (37981234,'a5774cb03afb498fb5471b596fc6a41da3576089eef4b6485304e6a3a0359ebf'),
    'data_aishell/wav/S0024.tar.gz': (34635225,'189c0ee135898d853b8fc58735a0026ce45e12a3cdd25719a5e35152bee8eb0d'),
    'data_aishell/wav/S0025.tar.gz': (38810408,'7a8a675eb35ef03bae027a90be9e192a7d090355f002d0aa47e877493249f626'),
    'data_aishell/wav/S0026.tar.gz': (32896046,'e2fb4dcc2c8f717ec611f6c4f5bc003cd977253871097d487cd7f719382ed6ea'),
    'data_aishell/wav/S0027.tar.gz': (45252205,'293f4ef7fef2ac3a71ce47d9ab83e94cbae3d2f1bcdec627e6a13d708c4af0e3'),
    'data_aishell/wav/S0028.tar.gz': (44198714,'fa35042dcc4ce0d23f452184ca0a03c61dcf08c0f9efacacb6f66272c2ebf3a3'),
    'data_aishell/wav/S0029.tar.gz': (33693564,'c25f60d69635d49161af8ee0ab7669e475e6b8c02e7a1b9a509153334d691606'),
    'data_aishell/wav/S0030.tar.gz': (43199577,'0d6bfe4dc37d1212d12a63d353801b84be9533d4e09ad3c7cc0fa5b70c5e87cd'),
    'data_aishell/wav/S0031.tar.gz': (32724230,'4d26153e9480e3168a58b027cf90c2e851ed4d2c73ac0925835b5dd78406b878'),
}


def fetch(work):
    root=work/'ai-source'
    root.mkdir(exist_ok=True)
    with ThreadPoolExecutor(5) as pool,ThreadPoolExecutor(5) as worker:
        def get(k):
            size,sha=FILES[k]
            download(root/Path(k).name,dict(size=size,hash=sha,path=k),PREFIX,pool)
        list(worker.map(get,FILES))
    return root


def train(work):
    root=fetch(work)
    out=work/'aishelltrain'
    out.mkdir(exist_ok=True)
    deny=set()
    wave=set()
    for name in TRAIN+DEV+NEW+('fleurstrain','archive'):
        for row in data(work,name):
            deny.add(h(row['expected']))
            wave.add(row['sha256'])
    table=(root/'aishell_transcript_v0.8.txt').read_text('utf8').splitlines()
    names={a:''.join(rest) for a,*rest in map(str.split,table)}
    rows=[]
    for file in FILES:
        if not file.endswith('.tar.gz'):
            continue
        with tarfile.open(root/Path(file).name,'r|gz') as pack:
            for item in pack:
                if not item.isfile() or not item.name.endswith('.wav'):
                    continue
                _,split,speaker,name=('/'+item.name).rsplit('/',3)
                if split!='train':
                    continue
                code=Path(name).stem
                text=names.get(code,'')
                if not re.fullmatch('[一-鿿]{7,72}',text) or h(text) in deny:
                    continue
                assert re.fullmatch('BAC[0-9]+S[0-9]+W[0-9]+',code)
                pcm=samples(pack.extractfile(item).read())
                if not 24000<len(pcm)<=19*32000:
                    continue
                sha=hashlib.sha256(pcm).hexdigest()
                assert sha not in wave
                wave.add(sha)
                deny.add(h(text))
                path='aishelltrain/'+code+'.pcm'
                rows.append(dict(code=code,source='AISHELL-1-train',speaker=speaker,expected=text,
                                  sha256=sha,seconds=len(pcm)/32000.,audio=path))
                (work/path).write_bytes(pcm)
    rows.sort(key=lambda z:z['code'])
    save(out/'manifest.json',rows)
    print(len(rows),sorted({r['speaker'] for r in rows}),sum(r['seconds'] for r in rows),
          fingerprint([(r['sha256'],r['expected']) for r in rows]),flush=True)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    train(Path(sys.argv[1]))
