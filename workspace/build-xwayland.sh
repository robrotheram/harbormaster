#!/bin/sh
set -eu

tar -xJf /tmp/xwayland.tar.xz --strip-components=1
CFLAGS="-I/usr/include/libdrm" meson setup build --prefix=/usr --buildtype=minsize --wrap-mode=nodownload \
        -Dsecure-rpc=false -Dglamor=false -Dglx=false -Ddri3=false -Dxvfb=false -Ddocs=false
ninja -C build -j4 hw/xwayland/Xwayland
strip build/hw/xwayland/Xwayland
