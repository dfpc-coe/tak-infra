ARG TAK_RELEASE=prod

FROM eclipse-temurin:25-jammy AS base
RUN apt update \
    && apt-get install -y cron emacs-nox net-tools vim certbot curl libxml2-utils unzip nodejs awscli

ENV HOME=/opt/tak
WORKDIR $HOME

COPY ./ $HOME/
COPY ./conf/ /opt/tak-conf/

RUN curl -fsSL https://gist.githubusercontent.com/ingalls/cd7b10d1de0d24fba1a32262869c492c/raw/watchdog.sh -o /opt/tak/watchdog.sh \
    && chmod +x /opt/tak/watchdog.sh

EXPOSE 80
EXPOSE 443
EXPOSE 8443
EXPOSE 8446
EXPOSE 9000
EXPOSE 9001


ENV NVM_DIR=/usr/local/nvm
ENV NODE_VERSION=24

FROM base AS release-staging
ENV TAK_VERSION=takserver-docker-5.10-DEV-60-a8abb7632
ENV TAK_SHA256=14b055bdb4996778c43b02ceb74b001211cf377f8360a08d02db94446abe98b7

FROM base AS release-prod
ENV TAK_VERSION=takserver-docker-5.10-DEV-47
ENV TAK_SHA256=10915101900de469f592bbf9b568acb9d8e573ca6b9846d2ab2cc4f8d3aa8c6b

FROM release-${TAK_RELEASE}
ARG TAK_RELEASE

RUN if [ ! -e "${TAK_VERSION}.zip" ]; then \
        curl -fsSL --proto '=https' --proto-redir '=https' --retry 5 --retry-all-errors --speed-limit 1000000 --speed-time 30 \
            -o "${TAK_VERSION}.zip" "https://tak-server-releases.s3.us-gov-east-1.amazonaws.com/${TAK_RELEASE}/${TAK_VERSION}.zip"; \
    fi \
    && echo "${TAK_SHA256:?TAK_SHA256 must be set}  ${TAK_VERSION}.zip" | sha256sum -c -

RUN TAK_DIR="$(echo "${TAK_VERSION}" | sed -E 's/(-[0-9]+)-[0-9a-f]{7,}$/\1/')" \
    && unzip -q "./${TAK_VERSION}.zip" \
    && rm "./${TAK_VERSION}.zip" \
    && rm -rf "./${TAK_DIR}/docker" \
    && cp -a "./${TAK_DIR}/tak/." ./ \
    && rm -rf "./${TAK_DIR}"

RUN mkdir -p $NVM_DIR \
    && curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash \
    && . $NVM_DIR/nvm.sh \
    && nvm install $NODE_VERSION \
    && nvm alias default $NODE_VERSION \
    && nvm use default \
    && npm install --no-progress --loglevel error \
    && npm install -g npm@11 --no-progress --loglevel error

ENTRYPOINT ["/bin/bash", "-c", "/opt/tak/start"]
