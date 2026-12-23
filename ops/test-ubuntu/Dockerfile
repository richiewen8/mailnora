FROM ubuntu:26.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends qemu-system-x86 qemu-utils cloud-image-utils genisoimage curl ca-certificates openssh-client
WORKDIR /vm
RUN base=https://cloud-images.ubuntu.com/resolute/current && \
    file=resolute-server-cloudimg-amd64.img && \
    curl -fsSLO "$base/$file" && curl -fsSLO "$base/SHA256SUMS" && \
    grep " $file$\| \*$file$" SHA256SUMS | sha256sum -c - && mv "$file" base.img
