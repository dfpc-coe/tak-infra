FROM public.ecr.aws/lambda/nodejs:26

COPY package*.json ${LAMBDA_TASK_ROOT}/

RUN npm install --no-progress --loglevel error

COPY tsconfig.json index.ts lib.ts ${LAMBDA_TASK_ROOT}/

RUN npm run build

CMD ["dist/index.handler"]
