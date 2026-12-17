set -e
base='-o UsePAM=yes -o PubkeyAuthentication=yes -o MaxStartups=100'
sshd=/usr/sbin/sshd
$sshd -p 2201 $base -o PasswordAuthentication=yes -o KbdInteractiveAuthentication=yes
$sshd -p 2202 $base -o KbdInteractiveAuthentication=yes -o AuthenticationMethods=publickey,keyboard-interactive
$sshd -p 2203 $base -o KexAlgorithms=diffie-hellman-group14-sha1 -o HostKeyAlgorithms=ssh-rsa \
  -o Ciphers=aes128-cbc -o MACs=hmac-sha1 -o PubkeyAcceptedAlgorithms=ssh-rsa
$sshd -p 2204 $base -o PasswordAuthentication=yes -o KbdInteractiveAuthentication=no -o PubkeyAuthentication=no
exec sleep infinity
