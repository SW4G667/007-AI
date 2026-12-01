import os,uuid
from fastapi.testclient import TestClient
from main import app
with TestClient(app) as c:
    h={"X-Atlas-Token":os.environ["ATLAS_UPPCODER_TOKEN"]}
    assert c.get("/v1/status").status_code==401
    assert c.get("/v1/status",headers={"X-Atlas-Token":"\u00e9".encode("utf-8")}).status_code==401
    assert c.get("/v1/status",headers=h).json()["database"]=="connected"
    key=str(uuid.uuid4())
    p={"id":key,"message":"test durable task"}
    assert c.post("/v1/tasks",headers=h,json=p).json()["status"]=="queued"
    assert c.post("/v1/tasks",headers=h,json=p).status_code==200
    assert c.post("/v1/tasks",headers=h,json={**p,"message":"different"}).status_code==409
    assert c.get("/v1/tasks/"+key,headers=h).json()["status"]=="queued"
    assert c.put("/v1/references",headers=h,json={"url":"https://example.com/docs","title":"Python testing","excerpt":"pytest is a testing framework"}).status_code==200
    for url in ("https://[broken", "https://example.com:bad/docs", "https://example.com:8080/docs"):
        assert c.put("/v1/references",headers=h,json={"url":url,"title":"Invalid","excerpt":"Invalid URL"}).status_code==400
    assert len(c.get("/v1/references",headers=h,params={"q":"pytest"}).json())==1
    assert c.post("/v1/worker/claim").status_code==401
    claimed=c.post("/v1/worker/claim",headers=h).json()
    assert claimed["id"]==key
    assert c.post("/v1/worker/claim",headers=h).json() is None
    endpoint="/v1/worker/tasks/"+key+"/complete"
    payload={"claim_id":claimed["claim_id"],"success":True,"output":"done"}
    assert c.post(endpoint,headers=h,json={**payload,"claim_id":str(uuid.uuid4())}).status_code==409
    assert c.post(endpoint,headers=h,json=payload).json()["status"]=="completed"
    assert c.post(endpoint,headers=h,json=payload).status_code==409
    assert c.get("/v1/tasks/"+key,headers=h).json()["result"]=={"output":"done"}
    from main import connect
    second=str(uuid.uuid4())
    c.post("/v1/tasks",headers=h,json={"id":second,"message":"interruption test"})
    expired=c.post("/v1/worker/claim",headers=h).json()
    with connect() as conn:
        conn.execute("UPDATE luxes_atlas_tasks SET lease_until=now()-interval '1 second' WHERE id=%s",(second,))
    assert c.post("/v1/worker/tasks/"+second+"/complete",headers=h,json={**payload,"claim_id":expired["claim_id"]}).status_code==409
    assert c.post("/v1/worker/claim",headers=h).json() is None
    assert c.get("/v1/tasks/"+second,headers=h).json()["status"]=="interrupted"
print("POSTGRES_TASKS_REFERENCES_AUTH_OK")
