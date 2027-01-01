from fastapi import FastAPI,HTTPException
from pydantic import BaseModel,Field
from .db import conn,init
app=FastAPI(title="ModelMeter API",version="0.1.1")
PRICES=[
 ("gpt-5.4-mini","OpenAI",.75,4.5,.075,"2026-12-05"),("claude-sonnet-5.6","Anthropic",2,10,.1,"2026-12-28"),
 ("claude-haiku-5.5","Anthropic",.1,.5,.01,"2026-12-28"),("gemini-3.8-flash","Google",1.5,7.5,.15,"2027-01-01"),
 ("gemini-3.5-flash-lite","Google",.3,2.5,.03,"2026-12-31"),("gemini-2.5-flash-lite","Google",.1,.4,.01,"2026-12-31")]
class Usage(BaseModel):
    id:str;date:str;model:str;feature:str="untagged"
    input_tokens:int=Field(ge=0);output_tokens:int=Field(ge=0);cached_tokens:int=Field(default=0,ge=0);calls:int=Field(default=1,ge=0)
class Estimate(BaseModel):
    calls:int=Field(ge=0);input_per_call:int=Field(ge=0);output_per_call:int=Field(ge=0);model:str;cached_pct:float=Field(default=0,ge=0,le=100)
def price_map():
    init()
    with conn() as c:
        rows=c.execute("SELECT * FROM prices").fetchall()
    m={r["model"].lower():{**dict(r),"custom":True} for r in rows}
    for model,prov,i,o,cached,asof in PRICES:
        m.setdefault(model,{"model":model,"provider":prov,"input_per_m":i,"output_per_m":o,"cached_per_m":cached,"as_of":asof})
    return m
# Date-aware shipped price history: (model, until_date_inclusive, input, output, cached) per 1M tokens.
# Gemini 3.8 Flash promo ran through 2026-12-31; from 2027-01-01 the rate doubled.
PRICE_HISTORY=[("gemini-3.8-flash","2026-12-31",.75,3.75,.075)]
def calc(model,inp,out,cached,pm,date=None):
    p=pm.get(model.strip().lower())
    if not p:return None
    i,o,cp=p["input_per_m"],p["output_per_m"],p["cached_per_m"]
    # A user-stored DB price overrides shipped history; shipped defaults are date-aware.
    if date and not p.get("custom"):
        for m,until,hi,ho,hc in PRICE_HISTORY:
            if m==model.strip().lower() and date<=until:i,o,cp=hi,ho,hc
    cached=min(cached,inp)
    return ((inp-cached)*i+cached*(cp if cp is not None else i)+out*o)/1e6
@app.get("/health")
def health():return {"ok":True,"service":"modelmeter","llm_calls":0}
@app.get("/prices")
def prices():return {"prices":list(price_map().values()),"note":"dated, editable; stale is flagged in app, never shown as current"}
@app.post("/usage",status_code=201)
def add(u:Usage):
    init()
    with conn() as c:
        c.execute("INSERT OR REPLACE INTO usage_rows VALUES (?,?,?,?,?,?,?,?)",(u.id,u.date,u.model,u.feature,u.input_tokens,u.output_tokens,u.cached_tokens,u.calls))
    return {"stored":u.id,"cost_usd":calc(u.model,u.input_tokens,u.output_tokens,u.cached_tokens,price_map(),u.date)}
@app.get("/summary")
def summary():
    init();pm=price_map()
    with conn() as c:rows=[dict(r) for r in c.execute("SELECT * FROM usage_rows ORDER BY date").fetchall()]
    total=0;unknown=[];by={}
    for r in rows:
        v=calc(r["model"],r["input_tokens"],r["output_tokens"],r["cached_tokens"],pm,r["date"])
        if v is None:unknown.append(r["model"])
        else:total+=v;by[r["model"]]=by.get(r["model"],0)+v
    return {"total_usd":round(total,6),"by_model":by,"unknown_models":sorted(set(unknown)),"rows":len(rows)}
@app.post("/estimate")
def estimate(e:Estimate):
    inp=e.calls*e.input_per_call;out=e.calls*e.output_per_call;cached=int(inp*e.cached_pct/100)
    v=calc(e.model,inp,out,cached,price_map())
    if v is None:raise HTTPException(404,"unknown model price — add a dated price first, cost is not guessed")
    return {"calls":e.calls,"input_tokens":inp,"output_tokens":out,"cached_tokens":cached,"cost_usd":round(v,6)}
