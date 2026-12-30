FROM public.ecr.aws/aws-observability/aws-for-fluent-bit:3.6.0@sha256:940db66f2f06d89f11b32e45b1f7a655f0735bcd10a6ef3bdeec9a2bc3a008e7

COPY fluent-bit.yaml /fluent-bit/etc/takserver.yaml
COPY --chmod=755 entrypoint.sh /takserver-entrypoint.sh

CMD ["/takserver-entrypoint.sh"]
