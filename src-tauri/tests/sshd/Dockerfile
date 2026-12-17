# Throwaway SSH servers for `cargo test --test sshd -- --ignored`. See sshd.rs.
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends openssh-server putty-tools \
 && mkdir -p /run/sshd /keys && useradd -m -s /bin/bash tester && echo 'tester:secret' | chpasswd
RUN cd /keys \
 && ssh-keygen -q -t rsa -b 2048 -N '' -f rsa && ssh-keygen -q -t ed25519 -N 'hunter2' -f ed25519 \
 && printf hunter2 > pass \
 && puttygen rsa -O private -o plain.ppk \
 && puttygen rsa -O private -o v3.ppk --new-passphrase pass \
 && puttygen rsa -O private -o v2.ppk --new-passphrase pass --ppk-param version=2 \
 && install -d -o tester -m 700 /home/tester/.ssh \
 && cat rsa.pub ed25519.pub > /home/tester/.ssh/authorized_keys \
 && chown tester /home/tester/.ssh/authorized_keys && chmod a+r /keys/*
COPY start.sh /
CMD ["bash", "/start.sh"]
