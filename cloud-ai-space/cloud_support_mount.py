"""Mount a separate signed inference API using the existing model pool."""
import cloud_support

def install(runtime):
    pool=runtime.v16.pool
    async def generate(data):
        return (await pool.generate('qwen-planner',data['message'],system=data['system'],history=data['history'],max_new_tokens=160))[:1700]
    cloud_support.configure_shared_generator(generate,lambda:pool.loaded_model_id=='qwen-planner',pool.spec('qwen-planner').repo)
    runtime.app.mount('/cloud-support',cloud_support.app)
