FROM python:3.12-alpine
RUN apk add --no-cache openssl
WORKDIR /app
COPY server.py ./
COPY web ./web
# Zertifikat wird beim ersten Start in /app/cert erzeugt (Volume, damit es erhalten bleibt)
VOLUME /app/cert
EXPOSE 8443
ENTRYPOINT ["python3", "server.py", "--quiet"]
CMD ["--port", "8443"]
