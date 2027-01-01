import calendar
import uuid
from datetime import date
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from .db import DB
app=FastAPI(title="SpendScope API",version="0.3.0"); db=DB()
class Sub(BaseModel):
    tool:str; vendor:str=""; category:str="Other"; owner:str=""; department:str=""
    amount:float; currency:str="USD"; cycle:str="monthly"; seats:int=0
    renewal:str=""; notice_days:int=30; contract_end:str=""; auto_renew:bool=True; criticality:str="important"
def monthly(s): return s["amount"] if s["cycle"]=="monthly" else s["amount"]/12 if s["cycle"]=="annual" else s["amount"]/3
def parse_date(s):
    try: return date.fromisoformat(s)
    except (ValueError,TypeError): return None
def add_months(d,months):
    y=d.year+(d.month-1+months)//12; m=(d.month-1+months)%12+1
    return date(y,m,min(d.day,calendar.monthrange(y,m)[1]))
@app.get("/health")
def health(): return {"status":"ok","service":"spendscope"}
@app.post("/subs",status_code=201)
def create(s:Sub):
    if s.cycle not in ("monthly","quarterly","annual"): raise HTTPException(422,"cycle must be monthly/quarterly/annual")
    if s.amount<=0: raise HTTPException(422,"amount must be > 0")
    if s.seats<0 or s.notice_days<0: raise HTTPException(422,"seats and notice_days must be >= 0")
    if len(s.currency)!=3 or not s.currency.isalpha(): raise HTTPException(422,"currency must be a 3-letter code")
    if s.renewal and not parse_date(s.renewal): raise HTTPException(422,"renewal must be YYYY-MM-DD")
    if s.contract_end and not parse_date(s.contract_end): raise HTTPException(422,"contract_end must be YYYY-MM-DD")
    i=uuid.uuid4().hex[:10]
    db.q("INSERT INTO subs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (i,s.tool,s.vendor or s.tool,s.category,s.owner,s.department,s.amount,s.currency.upper(),s.cycle,s.seats,
         s.renewal or str(date.today()),s.notice_days,s.contract_end,int(s.auto_renew),s.criticality))
    return {"id":i,**s.model_dump()}
@app.get("/subs")
def subs(): return db.all("SELECT * FROM subs ORDER BY category,tool")
@app.put("/subs/{sub_id}")
def update(sub_id:str,s:Sub):
    if not db.one("SELECT id FROM subs WHERE id=?",(sub_id,)): raise HTTPException(404,"sub not found")
    if s.cycle not in ("monthly","quarterly","annual"): raise HTTPException(422,"cycle must be monthly/quarterly/annual")
    if s.amount<=0: raise HTTPException(422,"amount must be > 0")
    if s.seats<0 or s.notice_days<0: raise HTTPException(422,"seats and notice_days must be >= 0")
    if len(s.currency)!=3 or not s.currency.isalpha(): raise HTTPException(422,"currency must be a 3-letter code")
    if s.renewal and not parse_date(s.renewal): raise HTTPException(422,"renewal must be YYYY-MM-DD")
    if s.contract_end and not parse_date(s.contract_end): raise HTTPException(422,"contract_end must be YYYY-MM-DD")
    db.q("UPDATE subs SET tool=?,vendor=?,category=?,owner=?,department=?,amount=?,currency=?,cycle=?,seats=?,renewal=?,notice_days=?,contract_end=?,auto_renew=?,criticality=? WHERE id=?",
        (s.tool,s.vendor or s.tool,s.category,s.owner,s.department,s.amount,s.currency.upper(),s.cycle,s.seats,
         s.renewal or str(date.today()),s.notice_days,s.contract_end,int(s.auto_renew),s.criticality,sub_id))
    return {"id":sub_id,**s.model_dump()}
@app.delete("/subs/{sub_id}")
def delete(sub_id:str):
    if not db.one("SELECT id FROM subs WHERE id=?",(sub_id,)): raise HTTPException(404,"sub not found")
    db.q("DELETE FROM subs WHERE id=?",(sub_id,)); return {"deleted":sub_id}
def overlap_math(rows):
    """rows: [(sub, monthly_home)]. Keeper priced at cheapest per-seat x largest seats,
    or the priciest tool when seat data is missing. Mirrors src/lib.ts."""
    total=sum(m for _,m in rows)
    if rows and all(s["seats"]>0 for s,_ in rows):
        keeper=min(total,min(m/s["seats"] for s,m in rows)*max(s["seats"] for s,_ in rows))
        return max(0.0,total-keeper),keeper,"per-seat"
    keeper=max((m for _,m in rows),default=0)
    return max(0.0,total-keeper),keeper,"priciest"
@app.get("/intelligence")
def intelligence(home:str="USD",eur:float|None=None,gbp:float|None=None,inr:float|None=None):
    # No rates supplied = built-in SAMPLE approximations, labelled as such, never passed off as live.
    supplied=eur is not None or gbp is not None or inr is not None
    rates={"USD":1,"EUR":eur if eur is not None else 0.92,
           "GBP":gbp if gbp is not None else 0.79,"INR":inr if inr is not None else 92.89}
    fx_label=("caller-supplied rates" if supplied else
              "SAMPLE RATES — built-in approximations, not live; pass eur/gbp/inr for real conversions")
    all_subs=subs(); rows=[]; unknown=set()
    for s in all_subs:
        if s["currency"]==home: m=monthly(s)
        elif s["currency"] in rates and home in rates: m=monthly(s)/rates[s["currency"]]*rates[home]
        else: unknown.add(s["currency"]); continue
        rows.append((s,m))
    total=sum(m for _,m in rows)
    cat={}; ven={}
    for s,m in rows:
        c=cat.setdefault(s["category"].strip().lower(),
            {"category":s["category"].strip() or "Other","monthly":0,"tools":[],"rows":[]})
        c["monthly"]+=m; c["rows"].append((s,m))
        if s["tool"].lower() not in [t.lower() for t in c["tools"]]: c["tools"].append(s["tool"])
        v=ven.setdefault(s["vendor"].strip().lower(),{"vendor":s["vendor"],"monthly":0}); v["monthly"]+=m
    overlaps=[]
    for c in cat.values():
        if len(c["tools"])>1:
            save,keeper,basis=overlap_math(c["rows"])
            overlaps.append({"category":c["category"],"tools":c["tools"],"monthly":round(c["monthly"],2),
                             "save_if_one":round(save,2),"keeper_monthly":round(keeper,2),"basis":basis})
    overlaps.sort(key=lambda o:-o["save_if_one"])
    by_vendor=sorted(({"vendor":v["vendor"],"monthly":round(v["monthly"],2),
                       "share":v["monthly"]/total if total else 0} for v in ven.values()),
                     key=lambda x:-x["monthly"])
    today=date.today(); renewals=[]; findings=[]
    for o in overlaps:
        findings.append(f"Overlap: {' + '.join(o['tools'])} in {o['category']} — consolidating to one "
                        f"could save up to {home} {round(o['save_if_one'])}/mo ({o['basis']})")
    seen={}
    for s in all_subs:
        k=(s["tool"].strip().lower(),s["vendor"].strip().lower()); seen[k]=seen.get(k,0)+1
    for s in all_subs:
        if seen[(s["tool"].strip().lower(),s["vendor"].strip().lower())]>1:
            findings.append(f"Duplicate entry: {s['tool']} ({s['vendor']}) appears more than once"); break
    for s in all_subs:
        ren=parse_date(s["renewal"]); days=(ren-today).days if ren else None
        notice_passed=days is not None and 0<=days<s["notice_days"] and bool(s["auto_renew"])
        renewals.append({"tool":s["tool"],"renewal":s["renewal"],"days":days,"notice_passed":notice_passed})
        if days is None: findings.append(f"{s['tool']} has an invalid renewal date")
        elif days<0: findings.append(f"{s['tool']} renewal date passed {-days}d ago — verify still active")
        elif notice_passed: findings.append(f"{s['tool']} auto-renews in {days}d, notice window passed")
        if not s["owner"]: findings.append(f"{s['tool']} has no owner")
    renewals.sort(key=lambda r:r["days"] if r["days"] is not None else 10**9)
    # 12-month cash forecast, same rules as the app: lumps on actual occurrence dates
    # (already-passed renewal this month not re-counted), non-auto-renew stops at term end.
    forecast=[]
    for i in range(12):
        first=add_months(date(today.year,today.month,1),i)
        month_end=add_months(first,1).fromordinal(add_months(first,1).toordinal()-1)
        cash=0.0
        for s,m in rows:
            if s["cycle"]=="monthly":
                end=None if s["auto_renew"] else (parse_date(s["contract_end"]) or parse_date(s["renewal"]))
                if not end: cash+=m
                elif end>=first:
                    # Partial final month prorated by active days, never billed full.
                    cash+=m*(end.day/month_end.day) if end<=month_end else m
                continue
            if not s["auto_renew"]: continue
            ren=parse_date(s["renewal"])
            if not ren: continue
            step=12 if s["cycle"]=="annual" else 3
            approx=((first.year-ren.year)*12+(first.month-ren.month))//step
            for k in (approx-1,approx,approx+1):
                occ=add_months(ren,k*step)
                if today<=occ and first<=occ<=month_end:
                    cash+=m*step; break
        forecast.append({"month":f"{first.year}-{first.month:02d}","total":round(cash)})
    if unknown: findings.append(f"No FX rate for {', '.join(sorted(unknown))} — excluded, never guessed")
    return {"home":home,"monthly":round(total,2),"annual":round(total*12,2),"fx":fx_label,
            "by_category":[{"category":c["category"],"monthly":round(c["monthly"],2),"tools":c["tools"]}
                           for c in sorted(cat.values(),key=lambda x:-x["monthly"])],
            "overlaps":overlaps,"by_vendor":by_vendor,
            "hhi":round(sum((v["share"]*100)**2 for v in by_vendor)),
            "unknown_fx":sorted(unknown),"renewals":renewals,"forecast":forecast,"findings":findings}
