from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.routes import health, cameras, projects, scans, ai_sculpt

app = FastAPI(title="ClayStudio VR API", version="0.1.0")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173"], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])
app.include_router(health.router, prefix="/api")
app.include_router(cameras.router, prefix="/api")
app.include_router(projects.router, prefix="/api")
app.include_router(scans.router, prefix="/api")
app.include_router(ai_sculpt.router, prefix="/api")


@app.get("/")
def root():
    return {"name": "ClayStudio VR API", "version": "0.1.0"}
