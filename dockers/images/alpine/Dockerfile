FROM alpine:3.22

RUN apk add --no-cache \
    openrc \
    sudo \
    bash \
    curl \
    ca-certificates \
    gcompat \
    nodejs \
    npm

# Development image: no default password, TUN requires an explicit --tun flag.
RUN adduser -D -s /bin/bash clashtui \
    && addgroup clashtui wheel \
    && echo "clashtui ALL=(ALL) NOPASSWD: ALL" > /etc/sudoers.d/clashtui

COPY images/alpine/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENTRYPOINT ["/entrypoint.sh"]
CMD ["sleep", "infinity"]
