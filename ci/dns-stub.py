"""CI only: a DNS server on 127.0.0.2:53 that answers "no such name" at once.

At every start, before it opens any listener, Stalwart asks the system resolver
for the DNSKEY of the root zone. A resolver that is slow to answer delays each
start of the test Stalwart. The tests need no name from DNS.
"""

import socket
import struct
import sys
import threading

ADDRESS = ("127.0.0.2", 53)


def reply(query):
    end = 12
    while query[end]:
        end += 1 + query[end]
    # The same ID and question, flags "response, NXDOMAIN", and no records.
    return query[:2] + struct.pack(">HHHHH", 0x8183, 1, 0, 0, 0) + query[12:end + 5]


def udp(server):
    while True:
        query, client = server.recvfrom(4096)
        server.sendto(reply(query), client)


def tcp(connection):
    with connection, connection.makefile("rb") as stream:
        while len(size := stream.read(2)) == 2:
            answer = reply(stream.read(struct.unpack(">H", size)[0]))
            connection.sendall(struct.pack(">H", len(answer)) + answer)


datagrams = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
datagrams.bind(ADDRESS)
streams = socket.create_server(ADDRESS)
threading.Thread(target=udp, args=(datagrams,), daemon=True).start()
# Both sockets are open: the step may go on.
open(sys.argv[1], "w").close()
while True:
    threading.Thread(target=tcp, args=(streams.accept()[0],), daemon=True).start()
