"""Django discovers Command classes in modules here.

Each command's Command(BaseCommand).handle() calls backend.docker_executor.
DockerExecutor directly.
"""
