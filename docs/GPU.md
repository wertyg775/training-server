## GPU Backend
The backend supports both Nvidia and AMD cards.

### Nvidia
- Previously ran on RTX 5060. Supported in latest pytorch versions

### AMD
- AMD cards use ROCm instead of CUDA. I own gfx906 AMD cards which last supported version is ROCm 6.4. rocBLAS kernels are dropped in 6.4 therefore Pytorch code versions here use ROCm 6.3.
