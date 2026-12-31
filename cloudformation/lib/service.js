import cf from '@openaddresses/cloudfriend';
import { NAMESPACE } from './certificates.js';

export default {
    Parameters: {
        EnableExecute: {
            Description: 'Allow SSH into docker container - should only be enabled for limited debugging',
            Type: 'String',
            AllowedValues: ['true', 'false'],
            Default: 'false'
        },
        CertificateCountry: {
            Description: '2 Letter Country Code',
            Type: 'String',
            Default: 'US'
        },
        CertificateState: {
            Description: '2 Letter State Code',
            Type: 'String',
            Default: 'CO'
        },
        CertificateCity: {
            Description: 'City Name',
            Type: 'String',
            Default: 'Grand-Junction'
        },
        CertificateOrg: {
            Description: 'Organization',
            Type: 'String',
            Default: 'TAK'
        },
        CertificateOrgUnit: {
            Description: 'Organization Unit',
            Type: 'String',
            Default: 'TAK-Unit'
        },
        RetentionCotDays: {
            Description: 'Days to retain CoT and GeoChat messages',
            Type: 'Number',
            MinValue: 1,
            Default: 7
        },
        RetentionFileDays: {
            Description: 'Days to retain Files and Mission Packages',
            Type: 'Number',
            MinValue: 1,
            Default: 60
        },
        EnableOIDC: {
            Description: 'Sign in to the TAK Server web interfaces through Authentik - requires the tak-oidc secret of the tak-authentik stack',
            Type: 'String',
            AllowedValues: ['true', 'false'],
            Default: 'true'
        },
        WatchdogTopicArn: {
            Description: 'SNS Topic ARN (ie: a Rootly connected topic) that the TAK Server watchdog publishes failures to - blank disables notifications',
            Type: 'String',
            Default: ''
        }
    },
    Conditions: {
        OIDCEnabled: cf.equals(cf.ref('EnableOIDC'), 'true'),
        HasWatchdogTopic: cf.not(cf.equals(cf.ref('WatchdogTopicArn'), ''))
    },
    Resources: {
        Listener443: {
            Type: 'AWS::ElasticLoadBalancingV2::Listener',
            Properties: {
                DefaultActions: [{
                    Type: 'forward',
                    TargetGroupArn: cf.ref('TargetGroup8446')
                }],
                LoadBalancerArn: cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-elb'])),
                Port: 443,
                Protocol: 'TCP'
            }
        },
        Listener8443: {
            Type: 'AWS::ElasticLoadBalancingV2::Listener',
            Properties: {
                DefaultActions: [{
                    Type: 'forward',
                    TargetGroupArn: cf.ref('TargetGroup8443')
                }],
                LoadBalancerArn: cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-elb'])),
                Port: 8443,
                Protocol: 'TCP'
            }
        },
        Listener8446: {
            Type: 'AWS::ElasticLoadBalancingV2::Listener',
            Properties: {
                DefaultActions: [{
                    Type: 'forward',
                    TargetGroupArn: cf.ref('TargetGroup8446')
                }],
                LoadBalancerArn: cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-elb'])),
                Port: 8446,
                Protocol: 'TCP'
            }
        },
        Listener8089: {
            Type: 'AWS::ElasticLoadBalancingV2::Listener',
            Properties: {
                DefaultActions: [{
                    Type: 'forward',
                    TargetGroupArn: cf.ref('TargetGroup8089')
                }],
                LoadBalancerArn: cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-elb'])),
                Port: 8089,
                Protocol: 'TCP'
            }
        },
        Listener9001: {
            Type: 'AWS::ElasticLoadBalancingV2::Listener',
            Properties: {
                DefaultActions: [{
                    Type: 'forward',
                    TargetGroupArn: cf.ref('TargetGroup9001')
                }],
                LoadBalancerArn: cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-elb'])),
                Port: 9001,
                Protocol: 'TCP'
            }
        },
        TargetGroup8443: {
            Type: 'AWS::ElasticLoadBalancingV2::TargetGroup',
            Properties: {
                Port: 8443,
                Protocol: 'TCP',
                TargetType: 'ip',
                VpcId: cf.importValue(cf.join(['tak-vpc-', cf.ref('Environment'), '-vpc'])),

                HealthCheckEnabled: true,
                HealthCheckIntervalSeconds: 30,
                HealthCheckPort: 8443,
                HealthCheckProtocol: 'TCP',
                HealthCheckTimeoutSeconds: 10,
                HealthyThresholdCount: 2
            }
        },
        TargetGroup8446: {
            Type: 'AWS::ElasticLoadBalancingV2::TargetGroup',
            Properties: {
                Port: 8446,
                Protocol: 'TCP',
                TargetType: 'ip',
                VpcId: cf.importValue(cf.join(['tak-vpc-', cf.ref('Environment'), '-vpc'])),

                HealthCheckEnabled: true,
                HealthCheckIntervalSeconds: 30,
                HealthCheckPort: 8446,
                HealthCheckProtocol: 'TCP',
                HealthCheckTimeoutSeconds: 10,
                HealthyThresholdCount: 2
            }
        },
        TargetGroup8089: {
            Type: 'AWS::ElasticLoadBalancingV2::TargetGroup',
            Properties: {
                Port: 8089,
                Protocol: 'TCP',
                TargetType: 'ip',
                VpcId: cf.importValue(cf.join(['tak-vpc-', cf.ref('Environment'), '-vpc'])),

                HealthCheckEnabled: true,
                HealthCheckIntervalSeconds: 30,
                HealthCheckPort: 8089,
                HealthCheckProtocol: 'TCP',
                HealthCheckTimeoutSeconds: 10,
                HealthyThresholdCount: 2
            }
        },
        TargetGroup9001: {
            Type: 'AWS::ElasticLoadBalancingV2::TargetGroup',
            Properties: {
                Port: 9001,
                Protocol: 'TCP',
                TargetType: 'ip',
                VpcId: cf.importValue(cf.join(['tak-vpc-', cf.ref('Environment'), '-vpc'])),

                // 9001 only listens when federation is enabled in CoreConfig
                HealthCheckEnabled: true,
                HealthCheckIntervalSeconds: 30,
                HealthCheckPort: 8446,
                HealthCheckProtocol: 'TCP',
                HealthCheckTimeoutSeconds: 10,
                HealthyThresholdCount: 2
            }
        },
        TaskDefinition: {
            Type: 'AWS::ECS::TaskDefinition',
            Properties: {
                Family: cf.stackName,
                Cpu: cf.join(['{{resolve:ssm:/tak-server-network-', cf.ref('Environment'), '/task-cpu}}']),
                Memory: cf.join(['{{resolve:ssm:/tak-server-network-', cf.ref('Environment'), '/task-memory}}']),
                NetworkMode: 'awsvpc',
                RequiresCompatibilities: ['FARGATE'],
                RuntimePlatform: {
                    CpuArchitecture: 'ARM64',
                    OperatingSystemFamily: 'LINUX'
                },
                Tags: [{
                    Key: 'Name',
                    Value: cf.join('-', [cf.stackName, 'api'])
                }],
                ExecutionRoleArn: cf.getAtt('ExecRole', 'Arn'),
                TaskRoleArn: cf.getAtt('TaskRole', 'Arn'),
                Volumes: [{
                    Name: cf.join([cf.stackName, '-tak']),
                    S3FilesVolumeConfiguration: {
                        FileSystemArn: cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-files'])),
                        AccessPointArn: cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-files-ap-certs']))
                    }
                },{
                    Name: cf.join([cf.stackName, '-coreconfig']),
                    S3FilesVolumeConfiguration: {
                        FileSystemArn: cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-files'])),
                        AccessPointArn: cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-files-ap-coreconfig']))
                    }
                },{
                    Name: cf.join([cf.stackName, '-logs'])
                },{
                    Name: cf.join([cf.stackName, '-logs-state'])
                }],
                ContainerDefinitions: [{
                    Name: 'api',
                    Image: cf.join([cf.accountId, '.dkr.ecr.', cf.region, '.amazonaws.com/tak-vpc-', cf.ref('Environment'), '-takserver:', cf.ref('GitSha')]),
                    MountPoints: [{
                        ContainerPath: '/opt/tak/certs/files',
                        SourceVolume: cf.join([cf.stackName, '-tak'])
                    },{
                        ContainerPath: '/opt/tak/config-persist',
                        SourceVolume: cf.join([cf.stackName, '-coreconfig'])
                    },{
                        ContainerPath: '/opt/tak/logs',
                        SourceVolume: cf.join([cf.stackName, '-logs'])
                    }],
                    PortMappings: [{
                        ContainerPort: 8443
                    },{
                        ContainerPort: 8446
                    },{
                        ContainerPort: 8089
                    },{
                        ContainerPort: 9001
                    }],
                    Environment: [{
                        Name: 'LDAP_DN',
                        Value: 'dc=ldap,dc=goauthentik,dc=io'
                    },{
                        Name: 'LDAP_SECURE_URL',
                        Value: cf.join(['ldaps://ldap.', cf.importValue(cf.join(['tak-vpc-', cf.ref('Environment'), '-hosted-zone-name'])), ':636'])
                    },{
                        Name: 'RETENTION_COT_DAYS',
                        Value: cf.ref('RetentionCotDays')
                    },{
                        Name: 'RETENTION_FILE_DAYS',
                        Value: cf.ref('RetentionFileDays')
                    },{
                        Name: 'StackName',
                        Value: cf.stackName
                    },{
                        Name: 'Environment',
                        Value: cf.ref('Environment')
                    },{
                        Name: 'CoreConfigDirectory',
                        Value: '/opt/tak/config-persist'
                    },{
                        Name: 'HostedDomain',
                        Value: cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-hosted'])),
                    },{
                        Name: 'PostgresURL',
                        Value: cf.join(['postgresql://', cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-db-endpoint'])), ':5432/takserver'])
                    },{
                        Name: 'COUNTRY',
                        Value: cf.ref('CertificateCountry')
                    },{
                        Name: 'STATE',
                        Value: cf.ref('CertificateState')
                    },{
                        Name: 'CITY',
                        Value: cf.ref('CertificateCity')
                    },{
                        Name: 'ORGANIZATION',
                        Value: cf.ref('CertificateOrg')
                    },{
                        Name: 'ORGANIZATIONAL_UNIT',
                        Value: cf.ref('CertificateOrgUnit')
                    },{
                        Name: 'WATCHDOG_SNS_TOPIC_ARN',
                        Value: cf.ref('WatchdogTopicArn')
                    },{
                        Name: 'WATCHDOG_METRIC_NAMESPACE',
                        Value: NAMESPACE
                    },
                    cf.if('OIDCEnabled', {
                        Name: 'OIDC_DISCOVERY_URL',
                        Value: cf.join(['https://auth.', cf.importValue(cf.join(['tak-vpc-', cf.ref('Environment'), '-hosted-zone-name'])), '/application/o/tak-server/.well-known/openid-configuration'])
                    }, cf.noValue)],
                    Secrets: [{
                        Name: 'InitialCoreConfigXml',
                        ValueFrom: cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-coreconfig-initial-secret']))
                    },{
                        Name: 'LDAP_SERVICE_USERNAME',
                        ValueFrom: cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-authentik-', cf.ref('Environment'), '/svc:username::'])
                    },{
                        Name: 'LDAP_SERVICE_USER_PASSWORD',
                        ValueFrom: cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-authentik-', cf.ref('Environment'), '/svc:password::'])
                    },{
                        Name: 'PostgresUsername',
                        ValueFrom: cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/rds/secret:username::'])
                    },{
                        Name: 'PostgresPassword',
                        ValueFrom: cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/rds/secret:password::'])
                    },
                    cf.if('OIDCEnabled', {
                        Name: 'OIDC_CLIENT_ID',
                        ValueFrom: cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-authentik-', cf.ref('Environment'), '/tak-oidc:clientId::'])
                    }, cf.noValue),
                    cf.if('OIDCEnabled', {
                        Name: 'OIDC_CLIENT_SECRET',
                        ValueFrom: cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-authentik-', cf.ref('Environment'), '/tak-oidc:clientSecret::'])
                    }, cf.noValue)],
                    LogConfiguration: {
                        LogDriver: 'awslogs',
                        Options: {
                            'awslogs-group': cf.join(['tak-server-network-', cf.ref('Environment')]),
                            'awslogs-region': cf.region,
                            'awslogs-stream-prefix': cf.stackName
                        }
                    },
                    Essential: true
                },{
                    Name: 'logs',
                    Image: cf.join([cf.accountId, '.dkr.ecr.', cf.region, '.amazonaws.com/tak-vpc-', cf.ref('Environment'), '-takserver:logs-', cf.ref('GitSha')]),
                    DependsOn: [{
                        ContainerName: 'api',
                        Condition: 'START'
                    }],
                    MountPoints: [{
                        ContainerPath: '/opt/tak/logs',
                        SourceVolume: cf.join([cf.stackName, '-logs']),
                        ReadOnly: true
                    },{
                        ContainerPath: '/var/lib/fluent-bit',
                        SourceVolume: cf.join([cf.stackName, '-logs-state'])
                    }],
                    Environment: [{
                        Name: 'AWS_REGION',
                        Value: cf.region
                    },{
                        Name: 'LOG_GROUP',
                        Value: cf.join(['tak-server-network-', cf.ref('Environment')])
                    },{
                        Name: 'LOG_STREAM_PREFIX',
                        Value: cf.stackName
                    }],
                    LogConfiguration: {
                        LogDriver: 'awslogs',
                        Options: {
                            'awslogs-group': cf.join(['tak-server-network-', cf.ref('Environment')]),
                            'awslogs-region': cf.region,
                            'awslogs-stream-prefix': cf.stackName
                        }
                    },
                    RestartPolicy: {
                        Enabled: true
                    },
                    Essential: false
                }]
            }
        },
        TaskRole: {
            Type: 'AWS::IAM::Role',
            Properties: {
                AssumeRolePolicyDocument: {
                    Version: '2012-10-17',
                    Statement: [{
                        Effect: 'Allow',
                        Principal: {
                            Service: 'ecs-tasks.amazonaws.com'
                        },
                        Action: 'sts:AssumeRole'
                    }]
                },
                Policies: [{
                    PolicyName: cf.join('-', [cf.stackName, 'api-policy']),
                    PolicyDocument: {
                        Statement: [{
                            Effect: 'Allow',
                            Action: [
                                'ssmmessages:CreateControlChannel',
                                'ssmmessages:CreateDataChannel',
                                'ssmmessages:OpenControlChannel',
                                'ssmmessages:OpenDataChannel'
                            ],
                            Resource: '*'
                        },{
                            Effect: 'Allow',
                            Action: [
                                'cloudwatch:PutMetricData'
                            ],
                            Resource: '*'
                        },{
                            Effect: 'Allow',
                            Action: [
                                'logs:CreateLogStream',
                                'logs:DescribeLogStreams',
                                'logs:PutLogEvents'
                            ],
                            Resource: [cf.join(['arn:', cf.partition, ':logs:', cf.region, ':', cf.accountId, ':log-group:tak-server-network-', cf.ref('Environment'), ':*'])]
                        },{
                            Effect: 'Allow',
                            Action: [
                                'kms:Decrypt',
                                'kms:GenerateDataKey'
                            ],
                            Resource: [
                                cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-kms']))
                            ]
                        },{
                            Effect: 'Allow',
                            Action: [
                                'secretsmanager:GetSecretValue'
                            ],
                            Resource: [
                                // Secret ARNs end in a random suffix: tak-server-network-cotak-staging/root-ca/revoke-m43Ei7
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/tak-int-ca-*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/tak-server-cert-*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/truststore-root-*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/truststore-int-ca-*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/root-ca/*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/intermediate-ca/*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/letsencrypt/cert-*'])
                            ]
                        },{
                            Effect: 'Allow',
                            Action: [
                                'secretsmanager:Put*'
                            ],
                            Resource: [
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/tak-admin-cert-*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/tak-int-ca-*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/tak-server-cert-*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/truststore-root-*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/truststore-int-ca-*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/root-ca/*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/intermediate-ca/*'])
                            ]
                        },{
                            Effect: 'Allow',
                            Action: [
                                's3files:ClientMount',
                                's3files:ClientWrite',
                                's3files:ClientRootAccess'
                            ],
                            Resource: [
                                cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-files']))
                            ]
                        },{
                            Effect: 'Allow',
                            Action: [
                                's3:GetObject',
                                's3:GetObjectVersion'
                            ],
                            Resource: [
                                cf.join(['arn:', cf.partition, ':s3:::', cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-files-bucket'])), '/*'])
                            ]
                        },{
                            Effect: 'Allow',
                            Action: [
                                's3:ListBucket'
                            ],
                            Resource: [
                                cf.join(['arn:', cf.partition, ':s3:::', cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-files-bucket']))])
                            ]
                        }]
                    }
                }]
            }
        },
        WatchdogPublishPolicy: {
            Type: 'AWS::IAM::Policy',
            Condition: 'HasWatchdogTopic',
            Properties: {
                PolicyName: cf.join('-', [cf.stackName, 'watchdog-policy']),
                Roles: [cf.ref('TaskRole')],
                PolicyDocument: {
                    Statement: [{
                        Effect: 'Allow',
                        Action: ['sns:Publish'],
                        Resource: [cf.ref('WatchdogTopicArn')]
                    }]
                }
            }
        },
        ExecRole: {
            Type: 'AWS::IAM::Role',
            Properties: {
                AssumeRolePolicyDocument: {
                    Version: '2012-10-17',
                    Statement: [{
                        Effect: 'Allow',
                        Principal: {
                            Service: 'ecs-tasks.amazonaws.com'
                        },
                        Action: 'sts:AssumeRole'
                    }]
                },
                Policies: [{
                    PolicyName: cf.join([cf.stackName, '-api-logging']),
                    PolicyDocument: {
                        Statement: [{
                            Effect: 'Allow',
                            Action: [
                                'logs:CreateLogStream',
                                'logs:PutLogEvents'
                            ],
                            Resource: [cf.join(['arn:', cf.partition, ':logs:', cf.region, ':', cf.accountId, ':log-group:tak-server-network-', cf.ref('Environment'), ':*'])]
                        },{
                            Effect: 'Allow',
                            Action: [
                                'secretsmanager:GetSecretValue'
                            ],
                            Resource: [
                                cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-coreconfig-initial-secret'])),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-authentik-', cf.ref('Environment'), '/svc-*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-authentik-', cf.ref('Environment'), '/tak-oidc-*']),
                                cf.join(['arn:', cf.partition, ':secretsmanager:', cf.region, ':', cf.accountId, ':secret:tak-server-network-', cf.ref('Environment'), '/rds/secret-*'])
                            ]
                        },{
                            Effect: 'Allow',
                            Action: [
                                'kms:Decrypt'
                            ],
                            Resource: [
                                cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-kms'])),
                                cf.importValue(cf.join(['tak-authentik-', cf.ref('Environment'), '-kms']))
                            ]
                        }]
                    }
                }],
                ManagedPolicyArns: [
                    cf.join(['arn:', cf.partition, ':iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy'])
                ],
                Path: '/service-role/'
            }
        },
        Service: {
            Type: 'AWS::ECS::Service',
            DependsOn: ['Listener443', 'Listener8443', 'Listener8446', 'Listener8089', 'Listener9001'],
            Properties: {
                ServiceName: cf.stackName,
                Cluster: cf.join(['tak-vpc-', cf.ref('Environment')]),
                TaskDefinition: cf.ref('TaskDefinition'),
                HealthCheckGracePeriodSeconds: 900,
                LaunchType: 'FARGATE',
                PropagateTags: 'SERVICE',
                EnableExecuteCommand: cf.ref('EnableExecute'),
                DesiredCount: 1,
                NetworkConfiguration: {
                    AwsvpcConfiguration: {
                        AssignPublicIp: 'DISABLED',
                        SecurityGroups: [
                            cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-service-sg']))
                        ],
                        Subnets:  [
                            cf.importValue(cf.join(['tak-vpc-', cf.ref('Environment'), '-subnet-private-a'])),
                            cf.importValue(cf.join(['tak-vpc-', cf.ref('Environment'), '-subnet-private-b']))
                        ]
                    }
                },
                LoadBalancers: [{
                    ContainerName: 'api',
                    ContainerPort: 8443,
                    TargetGroupArn: cf.ref('TargetGroup8443')
                },{
                    ContainerName: 'api',
                    ContainerPort: 8446,
                    TargetGroupArn: cf.ref('TargetGroup8446')
                },{
                    ContainerName: 'api',
                    ContainerPort: 8089,
                    TargetGroupArn: cf.ref('TargetGroup8089')
                },{
                    ContainerName: 'api',
                    ContainerPort: 9001,
                    TargetGroupArn: cf.ref('TargetGroup9001')
                }]
            }
        }
    }
};
