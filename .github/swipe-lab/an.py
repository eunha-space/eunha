import re,sys,statistics as st
b=None;res={'now':[], 'new':[]};vid={'now':[], 'new':[]}
L=open(sys.argv[1]).read().split('\n')
off=float(sys.argv[2]) if len(sys.argv)>2 else 0
for i,l in enumerate(L):
    if l.startswith('BUILD'): b=l.split('-')[1]
    if l.startswith('VIDEO'): vid[b].append(l)
    if b and re.match(r'(on|back) .*: row there',l):
        fr=[(int(x.split(':')[0]),*map(float,x.split(':')[1].split('/'))) for x in L[i+1].split()]
        if b=='new': fr=[(t,a,s+off,c) for t,a,s,c in fr]
        res[b].append((l.split(':')[0],fr))
for b,rs in res.items():
    r8=[];d8=[];d1=[];r1=[];gaps=[]
    for name,fr in rs:
        to=round(fr[-1][1]/402)*402
        if abs(fr[-1][1]-to)>3 or len(fr)<4: continue
        f=lambda k,n: next((t for j,(t,*v) in enumerate(fr) if all(abs(w[k]-to)<=n for w in [x[1:] for x in fr[j:]])),None)
        r8.append(f(0,8));d8.append(f(1,8));r1.append(f(0,1.6));d1.append(f(1,1.6))
        gaps.append(max(y[0]-x[0] for x,y in zip(fr,fr[1:])))
    q=lambda a:sorted(x for x in a if x is not None)
    print(b,len(rs),'row<8',st.median(q(r8)),'drawn<8',st.median(q(d8)),'row<1.6',st.median(q(r1)),'drawn<1.6',st.median(q(d1)),'biggest gap median',st.median(gaps),sorted(gaps)[-6:])
for name,fr in sorted(res['new'],key=lambda r:-len(r[1]))[:5]:
    print(name,' '.join(f'{t}:{a:.0f}/{s:.0f}/{c:.0f}' for t,a,s,c in fr))
for b in vid: 
    print(b); [print(v[:420]) for v in vid[b][:9]]
