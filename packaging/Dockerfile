FROM scratch
COPY bun /bun
COPY lib/ /lib/
COPY usr/share/licenses/ /usr/share/licenses/
WORKDIR /app
USER 1000:1000
ENTRYPOINT ["/bun"]
