import os
os.environ["SQLITE_PATH"]="/tmp/modelmeter-test.db"
try: os.remove("/tmp/modelmeter-test.db")
except FileNotFoundError: pass
from fastapi.testclient import TestClient
from app.main import app,calc,price_map
c=TestClient(app)
def test_health_zero_llm():
    assert c.get("/health").json()=={"ok":True,"service":"modelmeter","llm_calls":0}
def test_estimate_hand_checked():
    r=c.post("/estimate",json={"calls":1000,"input_per_call":2000,"output_per_call":500,"model":"gemini-3.5-flash-lite"})
    assert r.status_code==200 and abs(r.json()["cost_usd"]-1.85)<1e-9
def test_unknown_model_404_not_guessed():
    assert c.post("/estimate",json={"calls":1,"input_per_call":1,"output_per_call":1,"model":"no-such-model"}).status_code==404
    assert calc("no-such-model",10**6,10**6,0,price_map()) is None
def test_negative_rejected():
    assert c.post("/estimate",json={"calls":-1,"input_per_call":1,"output_per_call":1,"model":"gemini-3.5-flash-lite"}).status_code==422

def test_date_aware_gemini_price():
    pm=price_map()
    dec=calc("gemini-3.8-flash",10**6,10**6,0,pm,"2026-12-31")
    jan=calc("gemini-3.8-flash",10**6,10**6,0,pm,"2027-01-01")
    assert abs(dec-4.5)<1e-9 and abs(jan-9.0)<1e-9 and abs(jan/dec-2)<1e-9
    assert abs(calc("gemini-3.8-flash",10**6,0,10**6,pm,"2026-12-31")-.075)<1e-9
    assert abs(calc("gemini-3.8-flash",10**6,0,10**6,pm,"2027-01-01")-.15)<1e-9
    # estimate (no date) uses the current rate
    r=c.post("/estimate",json={"calls":1000,"input_per_call":1000,"output_per_call":1000,"model":"gemini-3.8-flash"})
    assert r.status_code==200 and abs(r.json()["cost_usd"]-9.0)<1e-9
